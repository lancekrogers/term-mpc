// term-mpc audio capture: records one CoreAudio input device, named on the
// command line, and writes interleaved f32le stereo at the device's own rate
// to stdout. Channels 1-2 are used; a mono device is copied to both sides.
//
//   capture --list                      input devices: "<channels>\t<rate>\t<name>" per line
//   capture --default                   the default input device's name (it is not opened)
//   capture <device name> [max seconds] stderr gets "ready <rate> <channels>" once audio flows;
//                                       with max seconds it exits after that much audio
//
// Exists because ffmpeg's avfoundation input keeps a single pending buffer and
// loses device buffers whenever two arrive before it reads (about 10% of the
// audio on a 48 kHz device), and the gaps shorten and detune every take.
//
// Only the named device is opened, never the default input; its sample rate
// and buffer size are read, never set. Exits when stdout breaks or stdin
// reaches EOF, so it cannot outlive the process that started it.
//
// Build: cc -O2 -o capture capture.c -framework AudioToolbox -framework CoreAudio -framework CoreFoundation
#include <AudioToolbox/AudioToolbox.h>
#include <CoreAudio/CoreAudio.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define RING_FRAMES (1 << 18)
#define MAX_RENDER 8192

static float ring[RING_FRAMES * 2];
static _Atomic uint64_t read_pos;
static _Atomic uint64_t write_pos;
static _Atomic uint64_t overflow;
static AudioUnit unit;
static UInt32 channels;
static float *scratch;

static UInt32 input_channels(AudioDeviceID dev) {
  AudioObjectPropertyAddress a = {kAudioDevicePropertyStreamConfiguration, kAudioDevicePropertyScopeInput,
                                  kAudioObjectPropertyElementMain};
  UInt32 size = 0;
  if (AudioObjectGetPropertyDataSize(dev, &a, 0, NULL, &size) != noErr || size == 0) return 0;
  AudioBufferList *list = malloc(size);
  UInt32 n = 0;
  if (list && AudioObjectGetPropertyData(dev, &a, 0, NULL, &size, list) == noErr)
    for (UInt32 i = 0; i < list->mNumberBuffers; i++) n += list->mBuffers[i].mNumberChannels;
  free(list);
  return n;
}

static int device_name(AudioDeviceID dev, char *out, size_t cap) {
  CFStringRef name = NULL;
  UInt32 size = sizeof name;
  AudioObjectPropertyAddress a = {kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal,
                                  kAudioObjectPropertyElementMain};
  out[0] = 0;
  if (AudioObjectGetPropertyData(dev, &a, 0, NULL, &size, &name) != noErr || !name) return 0;
  Boolean ok = CFStringGetCString(name, out, (CFIndex)cap, kCFStringEncodingUTF8);
  CFRelease(name);
  return ok;
}

static Float64 device_rate(AudioDeviceID dev) {
  Float64 rate = 0;
  UInt32 size = sizeof rate;
  AudioObjectPropertyAddress a = {kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal,
                                  kAudioObjectPropertyElementMain};
  AudioObjectGetPropertyData(dev, &a, 0, NULL, &size, &rate);
  return rate;
}

static AudioDeviceID *all_devices(int *count) {
  AudioObjectPropertyAddress a = {kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal,
                                  kAudioObjectPropertyElementMain};
  UInt32 size = 0;
  *count = 0;
  if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &a, 0, NULL, &size) != noErr) return NULL;
  AudioDeviceID *ids = malloc(size);
  if (!ids || AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, NULL, &size, ids) != noErr) {
    free(ids);
    return NULL;
  }
  *count = (int)(size / sizeof(AudioDeviceID));
  return ids;
}

static OSStatus on_input(void *ref, AudioUnitRenderActionFlags *flags, const AudioTimeStamp *ts, UInt32 bus,
                         UInt32 frames, AudioBufferList *unused) {
  (void)ref;
  (void)unused;
  if (frames > MAX_RENDER) frames = MAX_RENDER;
  AudioBufferList list;
  list.mNumberBuffers = 1;
  list.mBuffers[0].mNumberChannels = channels;
  list.mBuffers[0].mDataByteSize = frames * channels * sizeof(float);
  list.mBuffers[0].mData = scratch;
  OSStatus err = AudioUnitRender(unit, flags, ts, bus, frames, &list);
  if (err != noErr) return err;
  uint64_t w = atomic_load_explicit(&write_pos, memory_order_relaxed);
  uint64_t r = atomic_load_explicit(&read_pos, memory_order_acquire);
  if (RING_FRAMES - (w - r) < frames) {
    atomic_fetch_add(&overflow, frames);
    return noErr;
  }
  for (UInt32 i = 0; i < frames; i++) {
    uint64_t k = ((w + i) & (RING_FRAMES - 1)) * 2;
    float left = scratch[i * channels];
    ring[k] = left;
    ring[k + 1] = channels > 1 ? scratch[i * channels + 1] : left;
  }
  atomic_store_explicit(&write_pos, w + frames, memory_order_release);
  return noErr;
}

static void *watch_stdin(void *arg) {
  (void)arg;
  char buf[256];
  while (read(STDIN_FILENO, buf, sizeof buf) > 0) {
  }
  _exit(0);
  return NULL;
}

static int fail(const char *what, OSStatus err) {
  fprintf(stderr, "capture: %s (%d)\n", what, (int)err);
  return 1;
}

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_DFL);
  if (argc < 2 || argc > 3) {
    fprintf(stderr, "usage: capture --list | --default | <device name> [max seconds]\n");
    return 2;
  }
  double max_seconds = argc == 3 ? atof(argv[2]) : 0;
  if (argc == 3 && max_seconds <= 0) {
    fprintf(stderr, "capture: max seconds must be positive\n");
    return 2;
  }
  int count = 0;
  AudioDeviceID *ids = all_devices(&count);
  char name[512];
  if (strcmp(argv[1], "--list") == 0) {
    for (int i = 0; i < count; i++) {
      UInt32 n = input_channels(ids[i]);
      if (n > 0 && device_name(ids[i], name, sizeof name)) printf("%u\t%.0f\t%s\n", n, device_rate(ids[i]), name);
    }
    return 0;
  }
  if (strcmp(argv[1], "--default") == 0) {
    AudioDeviceID def = 0;
    UInt32 size = sizeof def;
    AudioObjectPropertyAddress a = {kAudioHardwarePropertyDefaultInputDevice, kAudioObjectPropertyScopeGlobal,
                                    kAudioObjectPropertyElementMain};
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, NULL, &size, &def) != noErr || def == 0 ||
        !device_name(def, name, sizeof name)) {
      fprintf(stderr, "capture: no default input device\n");
      return 1;
    }
    printf("%s\n", name);
    return 0;
  }
  AudioDeviceID dev = 0;
  int matches = 0;
  for (int i = 0; i < count; i++) {
    if (input_channels(ids[i]) == 0 || !device_name(ids[i], name, sizeof name)) continue;
    if (strcmp(name, argv[1]) == 0) {
      dev = ids[i];
      matches++;
    }
  }
  free(ids);
  if (matches != 1) {
    fprintf(stderr, matches == 0 ? "capture: no input device named \"%s\"\n" : "capture: several input devices named \"%s\"\n", argv[1]);
    return 1;
  }

  pthread_t stdin_thread;
  pthread_create(&stdin_thread, NULL, watch_stdin, NULL);

  AudioComponentDescription desc = {kAudioUnitType_Output, kAudioUnitSubType_HALOutput, kAudioUnitManufacturer_Apple,
                                    0, 0};
  AudioComponent comp = AudioComponentFindNext(NULL, &desc);
  if (!comp) return fail("no HAL unit", 0);
  OSStatus err = AudioComponentInstanceNew(comp, &unit);
  if (err != noErr) return fail("HAL unit", err);
  // Input on, output off, before the device is set: the unit must never open an output.
  UInt32 on = 1, off = 0;
  if ((err = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Input, 1, &on, sizeof on)))
    return fail("enable input", err);
  if ((err = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_EnableIO, kAudioUnitScope_Output, 0, &off, sizeof off)))
    return fail("disable output", err);
  if ((err = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &dev, sizeof dev)))
    return fail("select device", err);
  AudioDeviceID current = 0;
  UInt32 size = sizeof current;
  if (AudioUnitGetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &current, &size) ||
      current != dev)
    return fail("device not selected", 0);

  AudioStreamBasicDescription hw = {0};
  size = sizeof hw;
  if ((err = AudioUnitGetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 1, &hw, &size)))
    return fail("device format", err);
  channels = hw.mChannelsPerFrame > 0 ? hw.mChannelsPerFrame : 1;
  Float64 rate = hw.mSampleRate > 0 ? hw.mSampleRate : device_rate(dev);
  AudioStreamBasicDescription fmt = {0};
  fmt.mSampleRate = rate;
  fmt.mFormatID = kAudioFormatLinearPCM;
  fmt.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked;
  fmt.mBitsPerChannel = 32;
  fmt.mChannelsPerFrame = channels;
  fmt.mFramesPerPacket = 1;
  fmt.mBytesPerFrame = 4 * channels;
  fmt.mBytesPerPacket = 4 * channels;
  if ((err = AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output, 1, &fmt, sizeof fmt)))
    return fail("client format", err);
  scratch = calloc((size_t)MAX_RENDER * channels, sizeof(float));
  AURenderCallbackStruct cb = {on_input, NULL};
  if ((err = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_SetInputCallback, kAudioUnitScope_Global, 0, &cb, sizeof cb)))
    return fail("input callback", err);
  if ((err = AudioUnitInitialize(unit))) return fail("initialize", err);
  if ((err = AudioOutputUnitStart(unit))) return fail("start", err);
  fprintf(stderr, "ready %.0f %u\n", rate, (unsigned)channels);

  static float out[RING_FRAMES / 4 * 2];
  uint64_t reported = 0;
  uint64_t limit = max_seconds > 0 ? (uint64_t)(max_seconds * rate) : UINT64_MAX;
  for (;;) {
    usleep(2000);
    uint64_t r = atomic_load_explicit(&read_pos, memory_order_relaxed);
    uint64_t w = atomic_load_explicit(&write_pos, memory_order_acquire);
    while (r < w) {
      uint64_t n = w - r;
      uint64_t cap = sizeof out / sizeof out[0] / 2;
      if (n > cap) n = cap;
      if (n > limit - r) n = limit - r;
      for (uint64_t i = 0; i < n; i++) {
        uint64_t k = ((r + i) & (RING_FRAMES - 1)) * 2;
        out[i * 2] = ring[k];
        out[i * 2 + 1] = ring[k + 1];
      }
      size_t bytes = (size_t)n * 8;
      for (size_t done = 0; done < bytes;) {
        ssize_t put = write(STDOUT_FILENO, (char *)out + done, bytes - done);
        if (put <= 0) _exit(0);
        done += (size_t)put;
      }
      r += n;
      atomic_store_explicit(&read_pos, r, memory_order_release);
      if (r >= limit) _exit(0);
    }
    uint64_t lost = atomic_load(&overflow);
    if (lost != reported) {
      reported = lost;
      fprintf(stderr, "overflow %llu\n", (unsigned long long)lost);
    }
  }
}
