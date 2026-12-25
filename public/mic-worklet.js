// The mic's sound as Google takes it: 16-bit PCM in pieces of 100 ms (the page's audio runs at 16 kHz).
class Pcm extends AudioWorkletProcessor {
  piece = new Int16Array(1600);
  n = 0;
  process([[samples]]) {
    for (const s of samples ?? []) {
      this.piece[this.n++] = Math.max(-1, Math.min(1, s)) * 32767;
      if (this.n === 1600) this.port.postMessage(this.piece), (this.n = 0);
    }
    return true;
  }
}
registerProcessor("pcm", Pcm);
