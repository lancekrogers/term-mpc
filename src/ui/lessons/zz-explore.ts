import "../testenv.ts";
const { harness, closeHarness } = await import("./harness.ts");
const { link } = await import("../ctx.ts");
const h = await harness();
const s = h.state;
const host = link.host!;
const feed = (seconds: number, amp: number) => {
  const n = 2048;
  for (let done = 0; done < seconds * 44100; done += n) {
    const l = new Float32Array(n);
    for (let i = 0; i < n; i++) l[i] = amp * Math.sin(((done + i) * 2 * Math.PI * 220) / 44100);
    link.feedInput(l, l.slice());
    host.render(n);
  }
  h.app.advance(20);
};
const lib = (pad: number) => s.project.library.find(e => e.id === s.project.pads[pad].sample)?.path;
h.keys("ctrl+e"); console.log(s.mode, s.project.record, s.status);
console.log(h.screen().split("\n").slice(1, 18).map(l => l.slice(28, 72)).join("\n"));
h.keys("i", "i", "i"); console.log(s.project.record.thresholdDb, s.status);
for (let i = 0; i < 50; i++) h.app.press("i");
console.log(s.project.record.thresholdDb);
h.keys("z"); console.log("armed", s.status); feed(0.2, 0.001); console.log(link.status?.rec);
feed(0.5, 0.5); console.log(link.status?.rec?.state, s.status);
h.keys("z"); h.render(256); h.app.settle(); console.log("take", lib(0), s.mode, s.status);
h.keys("ctrl+a"); console.log(s.mode, s.cursor, s.status);
h.keys("y", "y", "y"); console.log("start", s.project.pads[0].start, s.status);
h.keys(":"); console.log(s.mode, s.status); console.log(h.screen().split("\n").slice(1, 18).map(l => l.slice(28, 72)).join("\n"));
h.type("My Hum"); h.keys("enter"); console.log("saved", lib(0), s.mode, s.status);
await closeHarness();
