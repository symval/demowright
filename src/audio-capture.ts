/**
 * Browser-side audio capture script.
 *
 * Injected via addInitScript. Monkey-patches AudioContext so that all audio
 * routed to ctx.destination gets tapped by a ScriptProcessorNode.
 * PCM float32 chunks are sent to Node, base64-encoded, via
 * page.exposeFunction('__qaHudAudioChunk').
 * Part of the demowright video overlay toolkit.
 */

export function generateAudioCaptureScript(): string {
  return `(${audioCaptureMain.toString()})();`;
}

function audioCaptureMain() {
  if ((window as any).__qaHudAudioCapture) return;
  (window as any).__qaHudAudioCapture = true;

  const BUFFER_SIZE = 4096;
  // ~-80 dBFS; below this a buffer is treated as silence and not forwarded
  const SILENCE_THRESHOLD = 1e-4;

  // base64 of the raw float32 samples: exact, and far cheaper to serialize
  // than an array of numbers. Keep btoa from before any page code runs.
  const toBase64 = window.btoa.bind(window);
  function encodeSamples(samples: Float32Array): string {
    const bytes = new Uint8Array(samples.buffer);
    let binary = "";
    // Slice to stay below the engine's limit on call arguments
    for (let i = 0; i < bytes.length; i += 0x2000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000) as any);
    }
    return toBase64(binary);
  }

  // Immediately patch AudioNode.prototype.connect BEFORE any AudioContext is created.
  // We'll intercept connections to any AudioDestinationNode and insert our tap.
  const origConnect = AudioNode.prototype.connect as Function;
  const origDisconnect = AudioNode.prototype.disconnect as Function;

  // Map each AudioDestinationNode to its interceptor GainNode
  const interceptors = new WeakMap<AudioDestinationNode, GainNode>();

  function getInterceptor(ctx: BaseAudioContext, dest: AudioDestinationNode): GainNode {
    let gain = interceptors.get(dest);
    if (gain) return gain;

    // Create tap: source → gain → processor → destination
    gain = ctx.createGain();
    const processor = ctx.createScriptProcessor(BUFFER_SIZE, 2, 2);

    processor.onaudioprocess = (e: AudioProcessingEvent) => {
      const left = e.inputBuffer.getChannelData(0);
      const right = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : left;

      // Pass through audio
      e.outputBuffer.getChannelData(0).set(left);
      if (e.outputBuffer.numberOfChannels > 1) {
        e.outputBuffer.getChannelData(1).set(right);
      }

      // Skip silent buffers — the tap fires continuously for the life of the
      // context, so forwarding silence would send (and store) N× wall-clock
      // samples for N AudioContexts. Node re-inserts gaps from timestamps.
      let peak = 0;
      for (let i = 0; i < left.length; i++) {
        const a = Math.abs(left[i]);
        const b = Math.abs(right[i]);
        if (a > peak) peak = a;
        if (b > peak) peak = b;
      }
      if (peak < SILENCE_THRESHOLD) return;

      // Send to Node
      const send = (window as any).__qaHudAudioChunk;
      if (typeof send === "function") {
        const interleaved = new Float32Array(left.length * 2);
        for (let i = 0; i < left.length; i++) {
          interleaved[i * 2] = left[i];
          interleaved[i * 2 + 1] = right[i];
        }
        send(encodeSamples(interleaved), ctx.sampleRate);
      }
    };

    origConnect.call(gain, processor);
    origConnect.call(processor, dest);
    interceptors.set(dest, gain);
    // Ensure the context is running so ScriptProcessorNode fires
    if (ctx.state === "suspended") (ctx as AudioContext).resume?.();
    return gain;
  }

  // Patch connect — redirect destination connections through our tap
  (AudioNode.prototype as any).connect = function (
    this: AudioNode,
    dest: any,
    output?: number,
    input?: number,
  ) {
    if (dest instanceof AudioDestinationNode) {
      const gain = getInterceptor(dest.context, dest);
      return origConnect.call(this, gain, output, input);
    }
    return origConnect.call(this, dest, output, input);
  };

  (AudioNode.prototype as any).disconnect = function (this: AudioNode, dest?: any) {
    if (dest instanceof AudioDestinationNode) {
      const gain = interceptors.get(dest);
      if (gain) return origDisconnect.call(this, gain);
    }
    return origDisconnect.call(this, dest);
  };

  // Also capture HTMLMediaElement audio by routing through Web Audio
  const mediaElements = new WeakSet<HTMLMediaElement>();
  const origPlay = HTMLMediaElement.prototype.play;

  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (!mediaElements.has(this)) {
      mediaElements.add(this);
      try {
        const ctx = new AudioContext();
        const source = ctx.createMediaElementSource(this);
        source.connect(ctx.destination); // will be intercepted by our patch
        // Ensure context is running (may be suspended in headless/autoplay-blocked)
        if (ctx.state === "suspended") ctx.resume();
      } catch {
        // CORS or already connected — ignore
      }
    }
    return origPlay.call(this);
  };
}
