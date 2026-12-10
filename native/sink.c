// term-mpc audio sink: reads interleaved s16le stereo 44.1 kHz PCM on stdin
// and plays it through the default output device.
//
// stdout protocol (text lines):
//   "ready <device_frames>"  once, after the output unit starts; device_frames
//                            is the device buffer + latency + safety offset,
//                            in 44.1 kHz frames
//   "<consumed>"             cumulative frames taken from the ring so far
//
// A reader thread fills a lock-free single-producer/single-consumer ring; the
// render callback drains it and plays silence on underrun (underrun frames are
// not counted as consumed). On stdin EOF the ring is drained and the process
// exits; it also exits when stdout breaks (the parent is gone).
//
// Build: cc -O2 -o sink sink.c -framework AudioToolbox -framework CoreAudio
#include <AudioToolbox/AudioToolbox.h>
#include <CoreAudio/CoreAudio.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define RATE 44100
#define RING_FRAMES (1 << 17)
#define READ_BYTES 16384

static int16_t ring[RING_FRAMES * 2];
static _Atomic uint64_t read_pos;
static _Atomic uint64_t write_pos;
static _Atomic int input_done;

static OSStatus render(void *ref, AudioUnitRenderActionFlags *flags, const AudioTimeStamp *ts, UInt32 bus,
                       UInt32 frames, AudioBufferList *io) {
  (void)ref;
  (void)flags;
  (void)ts;
  (void)bus;
  int16_t *out = (int16_t *)io->mBuffers[0].mData;
  uint64_t r = atomic_load_explicit(&read_pos, memory_order_relaxed);
  uint64_t w = atomic_load_explicit(&write_pos, memory_order_acquire);
  uint64_t avail = w - r;
  UInt32 take = avail < frames ? (UInt32)avail : frames;
  for (UInt32 i = 0; i < take; i++) {
    uint64_t k = ((r + i) & (RING_FRAMES - 1)) * 2;
    out[i * 2] = ring[k];
    out[i * 2 + 1] = ring[k + 1];
  }
  if (take < frames) memset(out + take * 2, 0, (frames - take) * 4);
  atomic_store_explicit(&read_pos, r + take, memory_order_release);
  return noErr;
}

static void *reader(void *arg) {
  (void)arg;
  static uint8_t buf[READ_BYTES];
  size_t have = 0;
  for (;;) {
    ssize_t n = read(STDIN_FILENO, buf + have, sizeof buf - have);
    if (n <= 0) break;
    have += (size_t)n;
    size_t frames = have / 4;
    size_t done = 0;
    while (done < frames) {
      uint64_t w = atomic_load_explicit(&write_pos, memory_order_relaxed);
      uint64_t r = atomic_load_explicit(&read_pos, memory_order_acquire);
      uint64_t space = RING_FRAMES - (w - r);
      if (space == 0) {
        usleep(1000);
        continue;
      }
      size_t chunk = frames - done < space ? frames - done : (size_t)space;
      for (size_t i = 0; i < chunk; i++) {
        uint64_t k = ((w + i) & (RING_FRAMES - 1)) * 2;
        memcpy(&ring[k], buf + (done + i) * 4, 4);
      }
      atomic_store_explicit(&write_pos, w + chunk, memory_order_release);
      done += chunk;
    }
    size_t used = frames * 4;
    memmove(buf, buf + used, have - used);
    have -= used;
  }
  atomic_store(&input_done, 1);
  return NULL;
}

static UInt32 device_frames(AudioUnit unit) {
  AudioDeviceID dev = 0;
  UInt32 size = sizeof dev;
  if (AudioUnitGetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &dev, &size) != noErr)
    return 0;
  UInt32 total = 0;
  AudioObjectPropertySelector sels[] = {kAudioDevicePropertyBufferFrameSize, kAudioDevicePropertyLatency,
                                        kAudioDevicePropertySafetyOffset};
  for (int i = 0; i < 3; i++) {
    AudioObjectPropertyAddress addr = {sels[i], kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain};
    UInt32 v = 0;
    size = sizeof v;
    if (AudioObjectGetPropertyData(dev, &addr, 0, NULL, &size, &v) == noErr) total += v;
  }
  Float64 rate = RATE;
  AudioObjectPropertyAddress ra = {kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeOutput,
                                   kAudioObjectPropertyElementMain};
  size = sizeof rate;
  AudioObjectGetPropertyData(dev, &ra, 0, NULL, &size, &rate);
  return rate > 0 ? (UInt32)((double)total * RATE / rate) : total;
}

static double now(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec + ts.tv_nsec / 1e9;
}

int main(void) {
  signal(SIGPIPE, SIG_DFL);
  AudioComponentDescription desc = {kAudioUnitType_Output, kAudioUnitSubType_DefaultOutput,
                                    kAudioUnitManufacturer_Apple, 0, 0};
  AudioComponent comp = AudioComponentFindNext(NULL, &desc);
  AudioUnit unit;
  if (!comp || AudioComponentInstanceNew(comp, &unit) != noErr) {
    fprintf(stderr, "sink: no default output unit\n");
    return 1;
  }
  AudioStreamBasicDescription fmt = {0};
  fmt.mSampleRate = RATE;
  fmt.mFormatID = kAudioFormatLinearPCM;
  fmt.mFormatFlags = kLinearPCMFormatFlagIsSignedInteger | kLinearPCMFormatFlagIsPacked;
  fmt.mBytesPerPacket = 4;
  fmt.mFramesPerPacket = 1;
  fmt.mBytesPerFrame = 4;
  fmt.mChannelsPerFrame = 2;
  fmt.mBitsPerChannel = 16;
  AURenderCallbackStruct cb = {render, NULL};
  if (AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, &fmt, sizeof fmt) != noErr ||
      AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &cb, sizeof cb) != noErr ||
      AudioUnitInitialize(unit) != noErr || AudioOutputUnitStart(unit) != noErr) {
    fprintf(stderr, "sink: could not start the output unit\n");
    return 1;
  }
  printf("ready %u\n", (unsigned)device_frames(unit));
  fflush(stdout);

  pthread_t thread;
  pthread_create(&thread, NULL, reader, NULL);

  uint64_t reported = 0;
  double done_at = 0;
  for (;;) {
    usleep(2000);
    uint64_t r = atomic_load(&read_pos);
    if (r != reported) {
      reported = r;
      if (printf("%llu\n", (unsigned long long)r) < 0 || fflush(stdout) != 0) break;
    }
    if (atomic_load(&input_done)) {
      if (done_at == 0) done_at = now();
      // Drain what was written, but never linger: the device may be stalled.
      if (atomic_load(&write_pos) == r || now() - done_at > 0.5) break;
    }
  }
  AudioOutputUnitStop(unit);
  AudioUnitUninitialize(unit);
  AudioComponentInstanceDispose(unit);
  return 0;
}
