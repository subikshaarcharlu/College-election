'use strict';

const app = document.getElementById('boothApp');
const toast = document.getElementById('toast');
const startVoice = document.getElementById('startVoice');
const completionVoice = document.getElementById('completionVoice');
const params = new URLSearchParams(location.search);

// Session storage is tab-specific. This lets one test computer open B01, B02, B03, etc.
// in separate windows without one booth replacing another booth's credentials.
let boothId = params.get('booth') || sessionStorage.getItem('sankara_booth_id') || '';
let boothKey = params.get('key') || sessionStorage.getItem('sankara_booth_key') || '';
if (params.get('booth') && params.get('key')) {
  sessionStorage.setItem('sankara_booth_id', boothId);
  sessionStorage.setItem('sankara_booth_key', boothKey);
  history.replaceState({}, '', `/booth.html?booth=${encodeURIComponent(boothId)}`);
}

let state = null;
let transitionLocked = false;
let pollInFlight = false;
let heartbeatInFlight = false;
let pollTimer = null;
let heartbeatTimer = null;
let completionTimer = null;
let lastCompletedSession = '';
let soundTestRunning = false;

function esc(value) {
  return String(value ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
}
function notify(message, type = '') {
  toast.textContent = message;
  toast.className = `toast show ${type}`;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { toast.className = 'toast'; }, 3200);
}
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function newRequestId() {
  return globalThis.crypto?.randomUUID?.() || `REQ-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
async function api(path, options = {}) {
  const method = options.method || 'GET';
  const timeoutMs = options.timeoutMs || (method === 'POST' ? 9000 : 5000);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const headers = {'X-Booth-ID':boothId,'X-Booth-Key':boothKey,...(options.headers||{})};
  let body = options.body;
  if (body && typeof body !== 'string') { headers['Content-Type']='application/json'; body=JSON.stringify(body); }
  try {
    const response = await fetch(path, {method,headers,body,cache:'no-store',signal:controller.signal});
    const data = await response.json().catch(()=>({}));
    if (!response.ok) { const error=new Error(data.error||`Request failed (${response.status})`); error.status=response.status; throw error; }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('The election server did not respond in time. Reconnecting safely.');
    throw error;
  } finally { clearTimeout(timeout); }
}
function statusClass(status) {
  if (status === 'LIVE') return 'status-live';
  if (status === 'PAUSED' || status === 'CLOSING') return 'status-paused';
  if (['CLOSED','VERIFICATION','PUBLISHED'].includes(status)) return 'status-closed';
  return '';
}
function fullHeader(election = {}, booth = {}) {
  return `<header class="institution-header booth-institution-header">
    <div class="institution-brand">
      <img class="institution-logo" src="/assets/sankara-logo-transparent.png" alt="Sankara Educational Institutions">
      <div class="institution-copy">
        <div class="institution-title-row"><span class="institution-sankara">SANKARA</span><span class="institution-autonomous">(AUTONOMOUS)</span></div>
        <div class="institution-college">COLLEGE OF SCIENCE AND COMMERCE</div>
        <div class="institution-recognition">Affiliated to Bharathiar University, Coimbatore | Approved by AICTE, New Delhi.</div>
        <div class="institution-recognition">Re-Accredited by NAAC with A+ Grade (C-II) | An ISO 9001:2015 Certified Institution.</div>
      </div>
    </div>
    <div class="header-meta">
      <div class="meta-pill"><span>Election</span><strong>${esc(election.mode||'TEST')}</strong></div>
      <div class="meta-pill"><span>Status</span><strong class="${statusClass(election.status)}">${esc(election.status||'CONNECTING')}</strong></div>
      <div class="meta-pill"><span>Booth</span><strong>${esc(booth.label||boothId||'Not registered')}</strong></div>
    </div>
  </header>`;
}
function progressFooter(session) {
  const total = Number(session?.positionsCount || state?.election?.positionsCount || 8);
  const completed = Number(session?.choicesCount || 0);
  const dots = Array.from({length:total},(_,i)=>`<span class="dot ${i<completed?'done':i===completed&&session?'active':''}">${i+1}</span>`).join('');
  return `<footer class="booth-footer"><span>Anonymous ballot • No student identity is stored</span><div class="footer-progress">${dots}</div><span>Server-confirmed one-click voting</span></footer>`;
}
function shell(content, session = state?.session, election = state?.election, booth = state?.booth) {
  return `<div class="booth-shell">${fullHeader(election||{},booth||{})}<main class="booth-main"><section class="booth-panel">${content}</section></main>${progressFooter(session)}</div>`;
}
function centerScreen({badge='SYSTEM',tone='blue',title,message,extra=''}) {
  app.innerHTML=shell(`<div class="center-state"><div class="center-card"><img class="center-logo" src="/assets/sankara-logo-transparent.png" alt="Sankara"><span class="state-badge ${tone}">${esc(badge)}</span><h1>${esc(title)}</h1><p>${esc(message)}</p>${extra}<div class="connection-line">${esc(state?.booth?.label||boothId||'Booth')} • Connected to the central local election server • v13</div></div></div>`);
}
function setupScreen(message='') {
  app.innerHTML=shell(`<div class="center-state"><div class="center-card"><img class="center-logo" src="/assets/sankara-logo-transparent.png"><span class="state-badge red">BOOTH SETUP REQUIRED</span><h1>This booth is not registered</h1><p>Open its unique URL from <strong>Admin → Booth Operations</strong>. For testing, each booth URL may be opened in a separate browser window on the same computer.</p>${message?`<div class="error-box">${esc(message)}</div>`:''}</div></div>`,null,{mode:'TEST',status:'SETUP'},{label:'Not registered'});
}
function waitingScreen() {
  const e=state.election,b=state.booth;
  if (!b.audioReady) {
    centerScreen({badge:'ONE-TIME BOOTH CHECK',tone:'amber',title:'Audio check required',message:'Play both election announcements and confirm they are clear at a moderate volume.',extra:'<div class="state-actions"><button id="soundTest" class="btn btn-maroon">RUN SOUND TEST</button></div>'});
    document.getElementById('soundTest').onclick=runSoundTest; return;
  }
  if (e.status==='SCHEDULED') return centerScreen({badge:'SCHEDULED',tone:'blue',title:'Election has not started',message:`Voting opens at ${new Date(e.startsAt).toLocaleString('en-IN')}.`});
  if (e.status==='PAUSED') return centerScreen({badge:'ELECTION PAUSED',tone:'amber',title:'Voting temporarily paused',message:'Please wait for instructions from the Polling Officer.'});
  if (['CLOSING','CLOSED','VERIFICATION','PUBLISHED'].includes(e.status)) return centerScreen({badge:'ELECTION CLOSED',tone:'red',title:'This booth is closed',message:'No new voting session can be started.'});
  if (b.state==='PAUSED') return centerScreen({badge:'BOOTH PAUSED',tone:'amber',title:'This booth is temporarily paused',message:'The Polling Officer can resume the exact current state safely.'});
  if (b.operatorLocked) return centerScreen({badge:'OFFICER LOCK',tone:'red',title:'Booth locked',message:'Please wait for the Polling Officer.'});
  if (b.state==='LOCKED') return centerScreen({badge:'READY FOR VERIFICATION',tone:'blue',title:'Waiting for the next voter',message:'After manual attendance and ID verification, the Polling Officer will open this booth.'});
  centerScreen({badge:'PREPARING',tone:'blue',title:'Preparing the voting screen',message:state.automaticStartError||'Please wait.'});
}
function readyScreen() {
  const postings=['President','Vice President','Secretary','Joint Secretary','Cultural Secretary','Joint Cultural Secretary','Sports Secretary','Joint Sports Secretary'];
  app.innerHTML=shell(`<div class="ready-screen"><div class="ready-card"><span class="state-badge green">POLLING OFFICER AUTHORIZED</span><h1>READY TO VOTE</h1><p class="ready-intro">You will vote for all eight postings. Read every candidate card carefully.</p><div class="ready-postings">${postings.map((x,i)=>`<span><b>${i+1}</b>${esc(x)}</span>`).join('')}</div><div class="ready-rules"><strong>ONE CLICK RECORDS THE CHOICE</strong><strong>NO BACK • NO EDIT • NO REVIEW</strong><strong>SELECT A CANDIDATE OR NOTA</strong></div><button id="startVoting" class="start-button" autofocus>START VOTING</button><div class="start-hint">Click using the trackpad/mouse or press the Spacebar.</div></div></div>`);
  const button=document.getElementById('startVoting'); button.focus(); button.onclick=startVoting;
}
function gridClass(count) {
  if (count<=4) return `options-${count}`;
  if (count===5) return 'options-5';
  if (count===6) return 'options-6';
  return 'options-7';
}
function candidateCard(candidate, positionId) {
  if (candidate.isNota) return `<article class="candidate-card nota-card" role="button" tabindex="0" data-position="${esc(positionId)}" data-candidate="${esc(candidate.id)}" aria-label="None of the Above"><div class="nota-symbol-wrap"><img src="/assets/nota-symbol.svg" alt="NOTA"></div><h2>NOTA</h2><div class="candidate-dept">NONE OF THE ABOVE</div></article>`;
  return `<article class="candidate-card" role="button" tabindex="0" data-position="${esc(positionId)}" data-candidate="${esc(candidate.id)}" aria-label="Candidate ${esc(candidate.candidate_number)} ${esc(candidate.name)}"><span class="candidate-number">${String(candidate.candidate_number).padStart(2,'0')}</span><div class="candidate-photo-wrap"><img class="candidate-photo" src="${esc(candidate.photo)}" alt="${esc(candidate.name)}" draggable="false"></div><h2 class="candidate-name">${esc(candidate.name)}</h2><div class="candidate-dept">${esc(candidate.department)}</div></article>`;
}
function ballotScreen() {
  const session=state.session; const position=session?.nextPosition;
  if (!position) return centerScreen({badge:'VERIFYING',tone:'blue',title:'Confirming the ballot',message:'Please do not refresh or click again.'});
  const cards=position.candidates.map(c=>candidateCard(c,position.id)).join('');
  const count=position.candidates.length;
  app.innerHTML=shell(`<div class="ballot-screen"><div class="posting-banner"><div class="posting-step">POSTING ${session.choicesCount+1} OF ${session.positionsCount}</div><div class="posting-title">${esc(position.title).toUpperCase()}</div><div class="posting-instruction">SELECT ONE CANDIDATE OR NOTA</div></div><div class="candidate-grid ${gridClass(count)}">${cards}</div></div>`,session);
  document.querySelectorAll('.candidate-card').forEach(card=>{
    const choose=()=>selectChoice(card,card.dataset.position,card.dataset.candidate);
    card.onclick=choose;
    card.ondblclick=e=>e.preventDefault();
    card.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}};
  });
}
function recoveringScreen(message) {
  app.innerHTML=shell(`<div class="center-state"><div class="center-card"><span class="state-badge amber">SAFE RECOVERY</span><div class="spinner recovery-spinner"></div><h1>Reconnecting safely</h1><p>${esc(message||'The central server is confirming the last recorded choice. Do not click again.')}</p></div></div>`,state?.session);
}
function completeScreen() {
  if (completionTimer) return;
  app.innerHTML=shell(`<div class="center-state completion-state"><div class="center-card"><div class="complete-mark">✓</div><span class="state-badge green">BALLOT SECURELY RECORDED</span><h1>VOTING COMPLETED</h1><p>Please leave the booth. The screen will clear automatically.</p></div></div>`,{positionsCount:8,choicesCount:8});
  playAudio(completionVoice,.78);
  completionTimer=setTimeout(async()=>{
    completionTimer=null;
    try{if(lastCompletedSession)await api(`/api/booth/sessions/${encodeURIComponent(lastCompletedSession)}/finish-display`,{method:'POST',body:{}});}catch{}
    await refreshState();
  },4300);
}
function stopAudio(audio){try{audio.pause();audio.currentTime=0;}catch{}}
async function playAudio(audio,volume=.75){stopAudio(audio);audio.volume=volume;try{await audio.play();}catch{}}
async function runSoundTest(){
  if(soundTestRunning)return; soundTestRunning=true;
  const button=document.getElementById('soundTest'); if(button){button.disabled=true;button.textContent='PLAYING…';}
  try{await playAudio(startVoice,.75);await sleep(1600);await playAudio(completionVoice,.78);await sleep(1900);await api('/api/booth/audio-ready',{method:'POST',body:{}});notify('Sound test completed.','success');await refreshState();}
  catch(error){notify(error.message,'error');if(button){button.disabled=false;button.textContent='RUN SOUND TEST';}}
  finally{soundTestRunning=false;}
}
async function startVoting(){
  if(transitionLocked)return; transitionLocked=true;
  const button=document.getElementById('startVoting'); if(button){button.disabled=true;button.textContent='STARTING…';}
  try{
    try{if(!document.fullscreenElement)await document.documentElement.requestFullscreen?.();}catch{}
    const result=await api('/api/booth/start',{method:'POST',body:{}});
    await playAudio(startVoice,.75);
    const next=await api('/api/booth/state'); state=next;
    if(state.session?.id!==result.sessionId) throw new Error('The new ballot could not be confirmed.');
    transitionLocked=false; ballotScreen();
  }catch(error){transitionLocked=false;notify(error.message,'error');await refreshState();}
}
function snapshotConfirms(snapshot,sessionId,before){
  if(snapshot?.booth?.state==='COMPLETE'&&snapshot.booth.currentSessionId===sessionId)return{completed:true,choicesCount:before+1};
  if(snapshot?.session?.id===sessionId&&Number(snapshot.session.choicesCount)>before)return{completed:false,choicesCount:Number(snapshot.session.choicesCount),nextPosition:snapshot.session.nextPosition};
  return null;
}
async function reconcile(sessionId,before){for(let i=0;i<4;i++){try{const snapshot=await api('/api/booth/state');const confirmed=snapshotConfirms(snapshot,sessionId,before);if(confirmed){state=snapshot;return confirmed;}}catch{}await sleep(350*(i+1));}return null;}
async function submitSelection(sessionId,positionId,candidateId,requestId,before){
  try{return await api(`/api/booth/sessions/${encodeURIComponent(sessionId)}/select`,{method:'POST',body:{positionId,candidateId,requestId}});}
  catch(error){if(error.status&&error.status<500)throw error;const confirmed=await reconcile(sessionId,before);if(confirmed)return confirmed;throw error;}
}
async function selectChoice(card,positionId,candidateId){
  if(transitionLocked||!state?.session)return; transitionLocked=true;
  const sessionId=state.session.id; const before=Number(state.session.choicesCount||0);
  document.querySelectorAll('.candidate-card').forEach(x=>{x.classList.add('locked');if(x!==card)x.classList.add('dimmed');}); card.classList.add('selected');
  try{
    const result=await submitSelection(sessionId,positionId,candidateId,newRequestId(),before);
    if(result.completed){lastCompletedSession=sessionId;state.booth.state='COMPLETE';state.booth.currentSessionId=sessionId;state.session=null;transitionLocked=false;completeScreen();}
    else{state.session.choicesCount=result.choicesCount;state.session.nextPosition=result.nextPosition;transitionLocked=false;ballotScreen();}
  }catch(error){transitionLocked=false;recoveringScreen(`${error.message} The server is checking the recorded choice.`);setTimeout(refreshState,700);}
}
function render(){
  if(!state)return;
  const booth=state.booth;
  if(booth.state==='COMPLETE'){lastCompletedSession=booth.currentSessionId||lastCompletedSession;return completeScreen();}
  if(booth.state==='ACTIVE'&&state.session){transitionLocked=false;return ballotScreen();}
  if(booth.state==='READY'&&!booth.operatorLocked&&state.election.status==='LIVE')return readyScreen();
  return waitingScreen();
}
async function refreshState(){
  if(!boothId||!boothKey)return setupScreen();
  try{state=await api('/api/booth/state');render();}
  catch(error){if(error.status===401)setupScreen(error.message);else if(!state)recoveringScreen(error.message);else notify(`${error.message} Reconnecting automatically.`,'error');}
}
function beginPolling(){
  const loop=async()=>{if(!pollInFlight&&!transitionLocked&&!completionTimer){pollInFlight=true;try{const next=await api('/api/booth/state');const changed=!state||next.booth.state!==state.booth.state||next.booth.operatorLocked!==state.booth.operatorLocked||next.session?.id!==state.session?.id||next.session?.choicesCount!==state.session?.choicesCount||next.election.status!==state.election.status;state=next;if(changed)render();}catch{}finally{pollInFlight=false;}}pollTimer=setTimeout(loop,1100);};
  pollTimer=setTimeout(loop,1100);
}
function beginHeartbeat(){
  const loop=async()=>{if(!heartbeatInFlight&&boothId&&boothKey){heartbeatInFlight=true;try{await api('/api/booth/heartbeat',{method:'POST',body:{},timeoutMs:3500});}catch{}finally{heartbeatInFlight=false;}}heartbeatTimer=setTimeout(loop,4500);};
  heartbeatTimer=setTimeout(loop,500);
}
function blockedShortcut(event){const key=event.key.toLowerCase();return event.key==='F12'||event.key==='F5'||(event.ctrlKey&&['r','l','u','s','p','n','t','w','h','j','o'].includes(key))||(event.ctrlKey&&event.shiftKey&&['i','j','c','delete'].includes(key))||(event.altKey&&['arrowleft','arrowright','home','f4'].includes(key));}
document.addEventListener('contextmenu',e=>e.preventDefault());
document.addEventListener('dragstart',e=>e.preventDefault());
document.addEventListener('selectstart',e=>e.preventDefault());
document.addEventListener('keydown',e=>{if(blockedShortcut(e)){e.preventDefault();e.stopPropagation();return;}if(e.key===' '&&state?.booth?.state==='READY'){const button=document.getElementById('startVoting');if(button){e.preventDefault();button.click();}}},{capture:true});
window.addEventListener('beforeunload',e=>{if(state?.session||state?.booth?.state==='READY'){e.preventDefault();e.returnValue='';}});
window.addEventListener('online',refreshState);
history.pushState(null,'',location.href);window.addEventListener('popstate',()=>history.pushState(null,'',location.href));

refreshState().finally(()=>{beginPolling();beginHeartbeat();});
