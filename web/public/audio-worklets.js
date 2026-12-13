// Audio worklets of Kameroun. They run in the audio thread of the browser.

// Collects the microphone samples in blocks of 20 ms (960 samples at 48 kHz) and sends
// them to the page, which encodes them.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(960);
    this.length = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (input) {
      for (let i = 0; i < input.length; i++) {
        this.block[this.length++] = input[i];
        if (this.length === this.block.length) {
          this.port.postMessage(this.block, [this.block.buffer]);
          this.block = new Float32Array(960);
          this.length = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("kameroun-capture", CaptureProcessor);

// Plays the decoded samples with a small jitter buffer. It starts after 120 ms of sound,
// and it drops old sound when more than 400 ms wait, thus the delay stays small.
class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.size = 0;
    this.playing = false;
    this.port.onmessage = (e) => {
      this.queue.push(e.data);
      this.size += e.data.length;
      const max = sampleRate * 0.4;
      while (this.size - this.offset > max && this.queue.length > 1) {
        const old = this.queue.shift();
        this.size -= old.length;
        this.offset = 0;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!this.playing) {
      if (this.size - this.offset >= sampleRate * 0.12) this.playing = true;
      else {
        out.fill(0);
        return true;
      }
    }
    for (let i = 0; i < out.length; i++) {
      if (this.queue.length === 0) {
        out.fill(0, i);
        this.playing = false;
        break;
      }
      const block = this.queue[0];
      out[i] = block[this.offset++];
      if (this.offset >= block.length) {
        this.queue.shift();
        this.size -= block.length;
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("kameroun-player", PlayerProcessor);
