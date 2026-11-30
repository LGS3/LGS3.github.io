'use strict';
const sounds = (() => {
  const names = ['seat', 'tick', 'scored', 'review', 'winner', 'tie'];
  const buffers = new Map();
  const pending = new Map();
  let context, master, enabled = true, volume = 0.7, generation = 0;
  const active = new Set();
  try {
    const prefs = JSON.parse(localStorage.getItem('split-audio-v1'));
    if (prefs) {
      enabled = prefs.enabled !== false;
      if (Number.isFinite(prefs.volume)) volume = Math.min(1,Math.max(0,prefs.volume));
    }
  } catch {}
  function load(name) {
    if (buffers.has(name)) return Promise.resolve(buffers.get(name));
    if (!pending.has(name)) {
      const task = fetch('audio/' + name + '.wav').then(response => {
        if (!response.ok) throw Error('Audio unavailable');
        return response.arrayBuffer();
      }).then(data => context.decodeAudioData(data)).then(buffer => {
        buffers.set(name,buffer);
        return buffer;
      }).catch(()=>null).finally(()=>pending.delete(name));
      pending.set(name,task);
    }
    return pending.get(name);
  }
  function unlock() {
    if (!enabled) return;
    try {
      if (!context) {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (!Audio) return;
        context = new Audio();
        master = context.createGain();
        master.gain.value = volume;
        master.connect(context.destination);
      }
      if (context.state !== 'running') context.resume().catch(()=>{});
      names.forEach(load);
    } catch {}
  }
  function stop() {
    generation++;
    for (const source of active) { try { source.stop(); } catch {} }
    active.clear();
  }
  async function play(name, preview=false) {
    if (!context || !enabled || !volume || document.hidden) return;
    const epoch=generation, start=performance.now();
    const buffer=await load(name);
    if (!buffer || !enabled || document.hidden || epoch!==generation || context.state!=='running') return;
    // A late download should never announce a previous turn.
    if (!preview && performance.now()-start>160) return;
    const source=context.createBufferSource();
    source.buffer=buffer;source.connect(master);active.add(source);
    source.onended=()=>{source.disconnect();active.delete(source)};
    source.start();
  }
  const toggle=document.getElementById('sound-toggle'), slider=document.getElementById('cue-volume');
  function sync(){
    toggle.textContent=enabled?'Sound: on':'Sound: off';
    toggle.removeAttribute('aria-pressed');
    slider.value=String(Math.round(volume*100));
    if(master)master.gain.setTargetAtTime(enabled?volume:0,context.currentTime,.005);
  }
  function save(){try{localStorage.setItem('split-audio-v1',JSON.stringify({enabled,volume}))}catch{}}
  toggle.onclick=()=>{enabled=!enabled;if(enabled){unlock()}else{stop()}sync();save()};
  slider.oninput=()=>{volume=Number(slider.value)/100;enabled=volume>0;if(!enabled)stop();sync();save()};
  const preview=document.getElementById('hear-cue');
  preview.onclick=async()=>{
    stop();
    if(!enabled||volume<=0){enabled=true;if(volume<=0)volume=.7;sync();save()}
    unlock();
    if(context) {
      try {await context.resume(); await play('winner',true)} catch {}
    }
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()});
  sync();
  return {unlock,play,stop};
})();
