// The mic button next to the message box: speech to text by Google (gemini-transcribe-live-1). The
// server gets a token that works once; the sound goes from here straight to Google. Loaded before app.js.

// Writes what is heard into box, at the cursor. Google sends the piece being spoken again and again as
// it changes (final: for the last time): each replaces the one before. What you type meanwhile stays,
// also inside that piece.
function dictation(box) {
  let text = box.value; // as last seen
  let piece = null; // { start, end, said, kept }: where it is in the box, its text, and that text when you edited it
  let typedAt = 0;
  let timer;
  const queue = [];
  const glued = /^[\s.,;:!?…)\]}%'’\u0e00-\u0e7f\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/; // no space goes before these

  // moves the piece along with what was typed since
  function sync() {
    const now = box.value;
    const most = Math.min(text.length, now.length);
    let after = 0; // the same at the end; the cursor stands right after what was typed
    while (after < Math.min(most, now.length - box.selectionEnd) && text.at(-1 - after) === now.at(-1 - after)) after++;
    let before = 0;
    while (before < most - after && text[before] === now[before]) before++;
    const cut = text.length - after;
    const moved = now.length - text.length;
    text = now;
    if (!piece || before >= piece.end) return;
    if (cut <= piece.start) (piece.start += moved), (piece.end += moved);
    // you edited it: your version stays, and only words after it are added
    else (piece.start = piece.end = Math.max(piece.end + moved, now.length - after)), (piece.kept = piece.said);
  }

  // what said has after the words of kept, which may have changed a little
  function added(said, kept) {
    if (said.startsWith(kept)) return said.slice(kept.length);
    const plain = (w) => w?.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const words = said.match(/\S+\s*/g) ?? [];
    const old = kept.match(/\S+/g) ?? [];
    const near = [0, -1, 1, -2, 2].find((d) => plain(words[old.length - 1 + d]) === plain(old.at(-1))) ?? 0;
    return words.slice(old.length + near).join("");
  }

  function write(said, final) {
    sync();
    if (!piece) {
      if (!said.trim()) return;
      const at = box.selectionEnd;
      const rest = text.slice(at);
      piece = { start: at, end: at, said: "" };
      if (rest && !glued.test(rest)) text = text.slice(0, at) + " " + rest;
    }
    piece.said = said || piece.said;
    const { start, end } = piece;
    const before = text.slice(0, start);
    let words = (piece.kept ? added(piece.said, piece.kept) : piece.said).trim();
    if (words && before && !/[\s([{¿¡]$/.test(before) && !glued.test(words)) words = " " + words;
    const moved = words.length - (end - start);
    const [from, to] = [box.selectionStart, box.selectionEnd].map((p) => (p >= end ? p + moved : Math.min(p, start + words.length)));
    box.value = text = before + words + text.slice(end);
    box.setSelectionRange(from, to);
    piece.end += moved;
    if (final) piece = null;
    box.dispatchEvent(new Event("input")); // grows the box, saves the draft
    if (to === text.length) box.scrollTop = box.scrollHeight;
  }

  const flush = () => {
    clearTimeout(timer);
    while (queue.length) write(...queue.shift());
  };
  // not into a word you are typing: once you pause for a second
  const soon = () => {
    clearTimeout(timer);
    const wait = typedAt + 1000 - Date.now();
    wait > 0 ? (timer = setTimeout(soon, wait)) : flush();
  };
  const typed = () => {
    if (box.value === text) return; // our own
    sync();
    typedAt = Date.now();
  };
  box.addEventListener("input", typed);
  return {
    hear: (said, final) => (queue.push([said, final]), soon()),
    end: () => (flush(), box.removeEventListener("input", typed)),
  };
}

const LOST = "The connection to Google was lost: the mic is off";
let mic = null; // the session, until its last words are in

// Ends it now, keeping what is in the box; words still on their way are dropped (the text was sent, or
// its chat left)
const micOff = () => mic?.end();

function micButton(form, box, folder) {
  const button = form.querySelector(".mic");
  const state = form.querySelector(".mic-state");
  button.onpointerdown = (e) => e.preventDefault(); // keep the keyboard as it is
  button.onclick = () => (button.getAttribute("aria-pressed") === "true" ? mic.stop() : start());

  async function start() {
    micOff();
    const me = (mic = { stop, end });
    const { hear, end: endText } = dictation(box);
    const early = []; // said before Google is ready
    let stream, audio, sock;
    let ready = false;
    let off = false; // the mic
    let over = false; // the session
    const show = (on, text) => (button.setAttribute("aria-pressed", String(on)), (state.textContent = text));
    show(true, "Starting…");
    const late = setTimeout(() => stop("No connection: the mic is off"), 15000);
    // a little before Google's own end at 10 minutes, so the last words still come
    const limit = setTimeout(() => stop("10 minutes are up: the mic is off. Tap it to go on"), 590000);
    const hidden = () => document.visibilityState === "hidden" && stop();
    const offline = () => stop(LOST);
    document.addEventListener("visibilitychange", hidden);
    addEventListener("offline", offline);

    // the mic goes off at once; Google gets 3 s to send the last words
    function stop(why) {
      if (off) return;
      off = true;
      clearTimeout(late);
      clearTimeout(limit);
      document.removeEventListener("visibilitychange", hidden);
      removeEventListener("offline", offline);
      stream?.getTracks().forEach((t) => t.stop());
      audio?.close();
      show(false, "");
      if (why) toast(why, { error: true });
      if (!ready || sock.readyState !== 1) return end();
      sock.send('{"realtimeInput":{"audioStreamEnd":true}}');
      setTimeout(end, 3000);
    }
    function end() {
      if (over) return;
      over = true;
      stop();
      sock?.close();
      endText();
      if (mic === me) mic = null;
    }

    let most = 100000; // over 2 s of sound that doesn't go out
    const send = (data) => {
      if (sock.bufferedAmount > most) return stop(LOST);
      sock.send(JSON.stringify({ realtimeInput: { audio: { data, mimeType: "audio/pcm;rate=16000" } } }));
    };
    try {
      if (!navigator.mediaDevices) throw new Error("The mic works only at the app's https:// address");
      audio = new AudioContext({ sampleRate: 16000 });
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (off) return stream.getTracks().forEach((t) => t.stop());
      stream.getTracks()[0].onended = () => stop("The phone took the mic back: it is off");
      await audio.audioWorklet.addModule("/mic-worklet.js");
      if (off) return;
      const worklet = new AudioWorkletNode(audio, "pcm");
      worklet.port.onmessage = ({ data }) => {
        if (off) return;
        const piece = btoa(String.fromCharCode(...new Uint8Array(data.buffer)));
        ready ? send(piece) : early.push(piece);
      };
      audio.createMediaStreamSource(stream).connect(worklet);
      const { url } = await api("mic", { folder: folder() });
      if (off) return;
      sock = new WebSocket(url);
      sock.binaryType = "arraybuffer"; // Google's JSON comes as binary; read at once, it stays in order
      sock.onopen = () => sock.send('{"setup":{"model":"models/gemini-transcribe-live-1"}}'); // the rest is in the token
      sock.onmessage = ({ data }) => {
        if (over) return;
        const m = JSON.parse(new TextDecoder().decode(data));
        if (m.setupComplete && !off) {
          clearTimeout(late);
          ready = true;
          show(true, "Listening");
          most += early.length * 5000; // these go out all at once
          early.forEach(send);
        }
        const { interimInputTranscription: interim, inputTranscription: final } = m.serverContent ?? {};
        if (interim) hear(interim.text ?? "", false);
        if (final) hear(final.text ?? "", true);
        if (m.goAway) stop("The 10 minutes are up: the mic is off. Tap it to go on");
      };
      sock.onclose = (e) => {
        stop(/quota|exhausted|limit/i.test(e.reason) ? "Google's limit is reached: the mic is off. Try again later" : LOST);
        end();
      };
    } catch (e) {
      const why = {
        NotAllowedError: "The mic isn't allowed: allow it for this site in Chrome's settings",
        NotFoundError: "This device has no mic",
        NotReadableError: "Another app is using the mic",
        TypeError: "Desktop unreachable", // fetch()
        AbortError: "Desktop unreachable", // addModule()
      };
      stop(why[e.name] || e.message);
    }
  }
}
