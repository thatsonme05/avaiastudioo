const _origFetch = window.fetch;

// Retry only safe/idempotent reads. Write operations are never retried
// automatically to avoid duplicate bookings, payments, uploads, or edits.
const RETRY_STATUS = new Set([408, 429, 502, 503, 504]);
const RETRY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const RETRY_MAX = 3;
const RETRY_BASE_MS = 350;

function sleep(ms){ return new Promise(resolve => setTimeout(resolve, ms)); }

async function fetchWithTransientRetry(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  if (!RETRY_METHODS.has(method)) return _origFetch(url, options);

  let attempt = 0;
  while (true) {
    try {
      const res = await _origFetch(url, options);
      if (!RETRY_STATUS.has(res.status) || attempt >= RETRY_MAX) return res;

      const retryAfter = Number(res.headers.get('Retry-After'));
      const backoff = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 8000)
        : Math.min(RETRY_BASE_MS * (2 ** attempt), 4000);
      const jitter = Math.floor(Math.random() * 150);
      await sleep(backoff + jitter);
      attempt += 1;
    } catch (err) {
      if (attempt >= RETRY_MAX) throw err;
      await sleep(Math.min(RETRY_BASE_MS * (2 ** attempt), 4000) + Math.floor(Math.random() * 150));
      attempt += 1;
    }
  }
}

window.fetch = function(url, options = {}) {
  if (typeof url === 'string' && url.startsWith('/api/')) {
    const token = localStorage.getItem('avaia_staff');
    if (token) {
      options.headers = { ...(options.headers || {}), 'Authorization': 'Bearer ' + token };
    }
  }
  return fetchWithTransientRetry(url, options).then(res => {
    if (res.status === 401 && url.includes('/api/') && !url.includes('/api/auth/')) {
      localStorage.removeItem('avaia_staff');
      localStorage.removeItem('avaia_staff_user');
      toast('Session expired. Please sign in again.', 'err');
      setTimeout(() => { document.getElementById('adm').style.display='none'; document.getElementById('gate').style.display='flex'; }, 1200);
    }
    return res;
  });
};

async function downloadWithAuth(url, filename){
  try{
    const r = await fetch(url); 
    if(!r.ok){
      let msg = 'Export failed.';
      try{ msg = (await r.json()).error || msg; }catch(e){}
      toast(msg, 'err');
      return;
    }
    const blob = await r.blob();
    const a = document.createElement('a');
    const objUrl = URL.createObjectURL(blob);
    a.href = objUrl; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(objUrl);
  }catch(e){
    toast('Export failed.', 'err');
  }
}
function exportExcel(){ downloadWithAuth('/api/bookings/export-excel','avaia-bookings.xlsx'); }
function exportBookingsCSV(){ downloadWithAuth('/api/bookings/export-csv','avaia-bookings.csv'); }
function exportMembersExcel(){ downloadWithAuth('/api/members/export-excel','avaia-members.xlsx'); }

function gv(id){const e=document.getElementById(id);return e?e.value.trim():'';}
function sv(id,v){const e=document.getElementById(id);if(e)e.value=v;}
function st(id,v){const e=document.getElementById(id);if(e)e.textContent=v;}
function openMo(id){const e=document.getElementById(id);if(e)e.classList.add('open');}
function closeMo(id){const e=document.getElementById(id);if(e)e.classList.remove('open');}
function fmtRp(n){return'IDR '+Number(n||0).toLocaleString('en-US');}
document.addEventListener('click',e=>{if(e.target.classList.contains('mo'))e.target.classList.remove('open');});
let _tt;
function toast(msg,type=''){
  const t=document.getElementById('_toast');if(!t)return;
  t.textContent=msg;t.className='toast '+(type==='ok'?'t-ok':type==='err'?'t-err':'')+' show';
  clearTimeout(_tt);_tt=setTimeout(()=>t.classList.remove('show'),3200);
}

/* ── CURRENT STAFF USER ── */
let CURRENT_STAFF = null;
function loadCurrentStaff(){
  const s = localStorage.getItem('avaia_staff_user');
  CURRENT_STAFF = s ? JSON.parse(s) : null;
  return CURRENT_STAFF;
}
function isAdminRole(){ return CURRENT_STAFF && CURRENT_STAFF.role==='admin'; }
function isInstructorRole(){ return CURRENT_STAFF && CURRENT_STAFF.role==='instructor'; }

/* ── GATE (single login for Admin & Instructor) ── */
async function gateLogin(){
  const u=gv('g-user'),p=gv('g-pass');
  if(!u||!p){showErr('Please enter your username and password.');return;}

  // A staff login always starts from a completely clean client identity.
  localStorage.removeItem('avaia_member_token');
  localStorage.removeItem('avaia_u');
  localStorage.removeItem('avaia_staff');
  localStorage.removeItem('avaia_staff_user');
  sessionStorage.clear();
  CURRENT_STAFF = null;

  const btn = document.querySelector('#gate button[onclick="gateLogin()"]');
  if(btn) btn.disabled = true;
  showErr('');

  try{
    // Admin/instructor login MUST use the staff endpoint.
    // Do not route the staff gate through member authentication.
    const r=await _origFetch('/api/auth/staff-login',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:u,password:p})
    });

    let d={};
    try{ d=await r.json(); }catch(e){}

    if(r.status===429){
      showErr(readableErrorMessage(d.error,'Too many attempts for this account. Please wait 15 minutes.'));
      return;
    }

    if(d.ok && d.token && d.user && (d.user.role==='admin' || d.user.role==='instructor')){
      localStorage.setItem('avaia_staff',d.token);
      localStorage.setItem('avaia_staff_user',JSON.stringify(d.user));
      showAdm();
    } else {
      showErr(readableErrorMessage(d.error,'Incorrect username or password.'));
    }
  }catch(e){
    console.error('staff login:',e);
    showErr('Could not connect to the server.');
  }finally{
    if(btn) btn.disabled = false;
  }
}
function showErr(m){const e=document.getElementById('gate-err');if(e){e.textContent=m;e.style.display='block';}}
function gateLogout(){
  // Fully switch identity: remove staff AND member client sessions.
  [
    'avaia_staff',
    'avaia_staff_user',
    'avaia_member_token',
    'avaia_u',
    'currentUser',
    'user',
    'CU',
    'authToken',
    'adminToken',
    'staffToken',
    'memberToken',
    'currentStaff',
    'currentStaffUser'
  ].forEach(key => localStorage.removeItem(key));
  try { sessionStorage.clear(); } catch(e) {}
  CURRENT_STAFF = null;
  window.location.replace('/');
}

/* ── STATE ── */
let AST={},ACls=[],ASch=[],ABk=[],AMb=[],AMsh=[],AFb=[],AStaff=[];

async function showAdm(){
  loadCurrentStaff();
  if(!CURRENT_STAFF){ document.getElementById('gate').style.display='flex'; return; }

  document.getElementById('gate').style.display='none';
  document.getElementById('adm').style.display='flex';

  buildSidebar();
  applyRoleVisibility();

  await loadAST();

  if(isAdminRole()){
    await Promise.all([loadABk(),loadAMb(),loadACls(),loadASch(),loadAMsh(),loadAFb(),loadAStaff()]);
  } else {
    await Promise.all([loadACls(),loadASch()]);
  }

  updateStats(); populateForms(); loadSysStatus();
  initAdminSocket();
  loadAdminNotifs();

  const who=document.getElementById('adm-whoami');
  if(who) who.textContent=CURRENT_STAFF.name+' · '+(CURRENT_STAFF.role==='admin'?'Administrator':'Instructor');

  if(!isAdminRole()){
    sw('schedule', document.querySelector('[data-section="schedule"]'));
  }
}

/* ── DYNAMIC SIDEBAR BASED ON ROLE ── */
function buildSidebar(){
  const side=document.getElementById('adm-sidebar');
  if(!side) return;

  if(isAdminRole()){
    side.innerHTML=`
      <div class="adm-side-sect">Overview</div>
      <button class="adm-link" data-section="dashboard" onclick="sw('dashboard',this)">Dashboard</button>
      <button class="adm-link" data-section="analytics" onclick="sw('analytics',this);loadAnalytics()">Analytics</button>
      <button class="adm-link" data-section="bookings" onclick="sw('bookings',this)">Bookings</button>
      <button class="adm-link" data-section="members" onclick="sw('members',this)">Members</button>
      <button class="adm-link" data-section="memberships" onclick="sw('memberships',this)">Membership Packages</button>
      <button class="adm-link" data-section="feedback" onclick="sw('feedback',this)">Feedback <span id="fb-badge" class="fb-count-badge" style="display:none">0</span></button>
      <button class="adm-link" data-section="reports" onclick="sw('reports',this);initReport()">Reports</button>
      <div class="adm-side-sect">Studio</div>
      <button class="adm-link" data-section="schedule" onclick="sw('schedule',this)">Schedule</button>
      <button class="adm-link" data-section="classes" onclick="sw('classes',this)">Classes</button>
      <div class="adm-side-sect">Team</div>
      <button class="adm-link" data-section="staff" onclick="sw('staff',this)">Manage Staff</button>
      <div class="adm-side-sect">Settings</div>
      <button class="adm-link" data-section="appearance" onclick="sw('appearance',this)">Appearance & Colors</button>
      <button class="adm-link" data-section="content" onclick="sw('content',this)">Content & Info</button>
      <button class="adm-link" data-section="email" onclick="sw('email',this);loadEmailStatus()">Email & Notifications</button>
      <button class="adm-link" data-section="payment" onclick="sw('payment',this)">Payment</button>
      <button class="adm-link" data-section="security" onclick="sw('security',this)">Security</button>
    `;
    document.querySelector('[data-section="dashboard"]').classList.add('active');
  } else {
    side.innerHTML=`
      <div class="adm-side-sect">Studio</div>
      <button class="adm-link" data-section="schedule" onclick="sw('schedule',this)">Schedule</button>
      <button class="adm-link" data-section="classes" onclick="sw('classes',this)">Classes</button>
      <div class="adm-side-sect">Account</div>
      <button class="adm-link" data-section="security" onclick="sw('security',this)">Change Password</button>
    `;
    document.querySelector('[data-section="schedule"]').classList.add('active');
  }
}

/* ── HIDE ELEMENTS INSTRUCTORS SHOULDN'T ACCESS ── */
function applyRoleVisibility(){
  const adminOnlyPanels=['dashboard','analytics','bookings','members','memberships','feedback','staff','appearance','content','payment'];
  if(!isAdminRole()){
    adminOnlyPanels.forEach(id=>{
      const el=document.getElementById('adm-'+id);
      if(el) el.remove();
    });
    const adminCredCard=document.getElementById('admin-cred-card');
    if(adminCredCard) adminCredCard.remove();
  } else {
    const staffPwCard=document.getElementById('staff-pw-card');
    if(staffPwCard) staffPwCard.remove();
  }
}

async function loadAST(){
  const r=await fetch('/api/settings'); AST=await r.json();
  const root=document.documentElement;
  if(AST.primaryColor) root.style.setProperty('--p',AST.primaryColor);
  if(AST.accentColor)  root.style.setProperty('--a',AST.accentColor);
  if(AST.bgColor)      root.style.setProperty('--bg',AST.bgColor);
  const n=AST.studioName||'Avaia Studio';
  document.title=n+' — Dashboard';
}

function populateForms(){
  if(!isAdminRole()) return;
  sv('sn-name',AST.studioName||''); sv('sn-tag',AST.tagline||'');
  sv('sa1',AST.about1||''); sv('sa2',AST.about2||''); sv('sa3',AST.about3||'');
  sv('si-addr',AST.address||''); sv('si-ph',AST.phone||''); sv('si-em',AST.email||''); sv('si-hr',AST.hours||''); sv('si-map',AST.mapEmbed||'');
  const pc=AST.primaryColor||'#5D3A24',ac=AST.accentColor||'#9C6B3D',bc=AST.bgColor||'#FDF8F6';
  sv('sc-p',pc);sv('sc-ph',pc);sv('sc-a',ac);sv('sc-ah',ac);sv('sc-bg',bc);sv('sc-bh',bc);
  syncC('sc-p','sc-ph');syncC('sc-a','sc-ah');syncC('sc-bg','sc-bh');
  [1,2,3].forEach(n=>{
    const key=n===1?'heroImage':'heroImage'+n;
    const hp=document.getElementById('hero-prev'+n);
    if(hp) hp.innerHTML=AST[key]?'<img src="'+AST[key]+'" style="width:100%;height:120px;object-fit:cover">':'<span style="color:var(--mt);font-size:12px">None yet</span>';
  });
  const ap=document.getElementById('about-prev');
  if(ap) ap.innerHTML=AST.aboutImage?'<img src="'+AST.aboutImage+'" style="width:100%;height:190px;object-fit:cover">':'<span style="color:var(--mt);font-size:13px">No photo yet</span>';
}
function syncC(pid,hid){
  const p=document.getElementById(pid),h=document.getElementById(hid); if(!p||!h) return;
  p.addEventListener('input',()=>{h.value=p.value;});
  h.addEventListener('input',()=>{ if(/^#[0-9A-Fa-f]{6}$/.test(h.value)) p.value=h.value; });
}

async function checkRes(r){
  if(r.ok) return true;
  let msg='Something went wrong ('+r.status+').';
  try{ const d=await r.json(); msg=readableErrorMessage(d,msg); }catch(e){}
  toast(msg,'err');
  return false;
}
function readableErrorMessage(value,fallback='Something went wrong. Please try again.'){
  let message=value;
  if(message && typeof message==='object'){
    if(message.code||message.hint||message.details||message.stack) return fallback;
    message=message.error||message.message||message.detail||'';
  }
  if(message==null) return fallback;
  message=String(message).trim();
  if(!message) return fallback;
  try{
    if(/^[\[{]/.test(message)){
      const parsed=JSON.parse(message);
      if(parsed && typeof parsed==='object' && (parsed.code||parsed.hint||parsed.details||parsed.stack)) return fallback;
      return readableErrorMessage(parsed,fallback);
    }
  }catch(e){ return fallback; }
  if(message.length>240 || /\b(?:postgres|postgrest|supabase|midtrans|pgrst|sqlstate|stack trace|syntax error|database|relation .* does not exist|column .* does not exist|violates .* constraint|permission denied|econn|etimedout)\b/i.test(message)) return fallback;
  return message;
}
async function patch(body){
  const r=await fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!(await checkRes(r))) return false;
  AST={...AST,...body};
  const el=document.documentElement;
  if(body.primaryColor) el.style.setProperty('--p',body.primaryColor);
  if(body.accentColor)  el.style.setProperty('--a',body.accentColor);
  if(body.bgColor)      el.style.setProperty('--bg',body.bgColor);
  return true;
}
async function saveName(){ if(await patch({studioName:gv('sn-name'),tagline:gv('sn-tag')})) toast('Name saved.','ok'); }
async function saveColors(){ if(await patch({primaryColor:gv('sc-ph')||gv('sc-p'),accentColor:gv('sc-ah')||gv('sc-a'),bgColor:gv('sc-bh')||gv('sc-bg')})) toast('Colors applied.','ok'); }
async function saveAbout(){ if(await patch({about1:gv('sa1'),about2:gv('sa2'),about3:gv('sa3')})) toast('Content saved.','ok'); }
async function saveContact(){ if(await patch({address:gv('si-addr'),phone:gv('si-ph'),email:gv('si-em'),hours:gv('si-hr')})) toast('Contact info saved.','ok'); }
async function saveMap(){ if(await patch({mapEmbed:gv('si-map')})) toast('Map updated.','ok'); }

async function uploadHeroN(input,n){
  const f=input.files[0]; if(!f) return;
  const key=n===1?'hero':'hero'+n;
  const form=new FormData(); form.append('hero',f);
  const r=await fetch('/api/settings/'+key+'-img',{method:'POST',body:form});
  if(!(await checkRes(r))){ input.value=''; return; }
  const d=await r.json();
  const dbKey=n===1?'heroImage':'heroImage'+n;
  AST[dbKey]=d.path;
  const hp=document.getElementById('hero-prev'+n);
  if(hp) hp.innerHTML='<img src="'+d.path+'" style="width:100%;height:120px;object-fit:cover">';
  toast('Photo '+n+' updated.','ok');
}
async function uploadAbout(input){
  const f=input.files[0]; if(!f) return;
  const form=new FormData(); form.append('aboutImg',f);
  const r=await fetch('/api/settings/about-img',{method:'POST',body:form});
  if(!(await checkRes(r))){ input.value=''; return; }
  const d=await r.json();
  AST.aboutImage=d.path;
  const ap=document.getElementById('about-prev');
  if(ap) ap.innerHTML='<img src="'+d.path+'" style="width:100%;height:190px;object-fit:cover">';
  toast('About Us photo updated.','ok');
}

/* ── CHANGE OWN PASSWORD (admin or instructor) ── */
async function saveStaffPassword(){
  const cp=gv('staff-cur'),np=gv('staff-new'),cf=gv('staff-confirm');
  if(!cp||!np){toast('Please enter your current and new password.','err');return;}
  if(np!==cf){toast('Password confirmation does not match.','err');return;}
  if(np.length<8){toast('New password must be at least 8 characters.','err');return;}
  const r=await fetch('/api/auth/staff-password',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({currentPassword:cp,newPassword:np})});
  const d=await r.json();
  if(d.ok){ sv('staff-cur','');sv('staff-new','');sv('staff-confirm',''); toast('Password updated successfully.','ok'); }
  else toast(readableErrorMessage(d.error,'Failed to update password.'),'err');
}

function updateStats(){
  if(!isAdminRole()) return;
  const confirmedBk=ABk.filter(b=>b.status==='confirmed');
  st('s-bk',confirmedBk.length); st('s-mb',AMb.length); st('s-cl',ACls.length);
  loadDashboardRevenue(); // fetches the accurate total (bookings + membership packages) from the server
  const unread=AFb.filter(f=>f.status==='unread').length;
  const badge=document.getElementById('fb-badge');
  if(badge){ if(unread>0){badge.textContent=unread;badge.style.display='inline-block';}else badge.style.display='none'; }
}
function populateDbRevYearFilter(){
  const sel=document.getElementById('db-rev-f-year'); if(!sel) return;
  const current=sel.value;
  const curY=new Date().getFullYear();
  const years=[]; for(let y=curY;y>=curY-5;y--) years.push(y);
  sel.innerHTML='<option value="">All Years</option>'+years.map(y=>`<option value="${y}">${y}</option>`).join('');
  if(years.includes(Number(current))) sel.value=current;
}
function onDbRevDateFilterChange(){
  if(gv('db-rev-f-date')){ sv('db-rev-f-month',''); sv('db-rev-f-year',''); }
  applyDbRevenueFilter();
}
function applyDbRevenueFilter(){
  const date=gv('db-rev-f-date');
  if(date){ sv('db-rev-f-month',''); sv('db-rev-f-year',''); }
  const month=gv('db-rev-f-month');
  const year=gv('db-rev-f-year');
  loadDashboardRevenue({date,month,year});
}
function clearDbRevenueFilter(){
  sv('db-rev-f-date',''); sv('db-rev-f-month',''); sv('db-rev-f-year','');
  loadDashboardRevenue();
}
async function loadDashboardRevenue(filter){
  if(!isAdminRole()) return;
  try{
    populateDbRevYearFilter();
    let url='/api/stats/admin';
    if(filter && (filter.date||filter.month||filter.year)){
      const qs=new URLSearchParams();
      if(filter.date){ qs.set('from',filter.date); qs.set('to',filter.date); }
      if(filter.year) qs.set('year',filter.year);
      if(filter.month) qs.set('month',filter.month);
      url+='?'+qs.toString();
    }
    const r=await fetch(url); const d=await r.json();
    if(d.error) return;
    const usingFilter = d.summary.filteredRange!=null;
    st('s-rev', fmtRp(usingFilter ? d.summary.filteredRevenue : d.summary.totalRevenue));
  }catch(e){ /* leave last known value on transient failure */ }
}

/* ── BOOKINGS (admin only) ── */
function bkStatusBadge(b){
  if(b.status==='cancelled') return '<span class="badge" style="background:#fde8e8;color:#b52b2b">Cancelled</span>';
  if(b.status==='no-show')   return '<span class="badge" style="background:#fdf0e0;color:#9a6a1a">No Show</span>';
  return '<span class="badge b-ok">Confirmed</span>';
}
async function loadABk(){
  const r=await fetch('/api/bookings'); ABk=await r.json();
  const db=document.getElementById('dash-bk');
  if(db) db.innerHTML=ABk.slice(0,6).map(b=>'<tr><td>'+b.name+'</td><td>'+b.class+'</td><td>'+b.date+'</td><td>'+b.time+'</td><td>'+fmtRp(b.amount)+'</td><td>'+bkStatusBadge(b)+'</td></tr>').join('')||'<tr><td colspan="6" style="padding:16px;color:var(--mt)">None yet.</td></tr>';
  populateBkYearFilter();
  renderABkTable();
}
// Booking dates are normally the app's own "September 1, 2026" style string,
// but bookings imported from Excel keep whatever text was in that column, so
// parsing can fail for oddly-formatted imports — returns null rather than an
// invalid Date so callers can just skip those rows from a narrowed filter.
function parseBkDate(dateStr){
  if(!dateStr) return null;
  const d=new Date(dateStr);
  return isNaN(d.getTime()) ? null : d;
}
function populateBkYearFilter(){
  const sel=document.getElementById('bk-f-year'); if(!sel) return;
  const current=sel.value;
  const years=[...new Set(ABk.map(b=>{const d=parseBkDate(b.date);return d?d.getFullYear():null;}).filter(Boolean))].sort((a,b)=>b-a);
  sel.innerHTML='<option value="">All Years</option>'+years.map(y=>'<option value="'+y+'">'+y+'</option>').join('');
  if(years.includes(Number(current))) sel.value=current;
}
function onBkDateFilterChange(){
  // An exact date is the most specific filter, so picking one clears the
  // broader month/year dropdowns rather than trying to combine with them.
  if(gv('bk-f-date')){ sv('bk-f-month',''); sv('bk-f-year',''); }
  renderABkTable();
}
function clearBkFilters(){
  sv('bk-f-name',''); sv('bk-f-date',''); sv('bk-f-month',''); sv('bk-f-year','');
  renderABkTable();
}
function renderABkTable(){
  const ab=document.getElementById('all-bk-body'); if(!ab) return;
  const fName=gv('bk-f-name').trim().toLowerCase(); // free-text substring match on name
  const fDate=gv('bk-f-date');   // yyyy-mm-dd from <input type="date">, or ''
  const fMonth=gv('bk-f-month'); // '1'-'12', or ''
  const fYear=gv('bk-f-year');   // e.g. '2026', or ''

  const filtered = ABk.filter(b=>{
    if(fName && !String(b.name||'').toLowerCase().includes(fName)) return false;
    if(!fDate && !fMonth && !fYear) return true;
    const d=parseBkDate(b.date);
    if(!d) return false;
    if(fDate){
      const iso=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
      return iso===fDate;
    }
    if(fMonth && (d.getMonth()+1)!==Number(fMonth)) return false;
    if(fYear && d.getFullYear()!==Number(fYear)) return false;
    return true;
  });

  const countEl=document.getElementById('bk-f-count');
  if(countEl) countEl.textContent = (fName||fDate||fMonth||fYear) ? ('Showing '+filtered.length+' of '+ABk.length+' bookings') : '';

  const _tok=localStorage.getItem('avaia_staff')||'';
  ab.innerHTML=filtered.map(b=>{
    const noShowBtn = b.status==='confirmed' ? '<button class="btn bo bsm" onclick="markNoShow(\''+b.id+'\')">No Show</button>' : '';
    return '<tr><td>'+b.name+'</td><td>'+b.class+'</td><td>'+b.date+'</td><td>'+b.time+'</td><td>'+(b.phone||'—')+'</td><td>'+fmtRp(b.amount)+'</td><td style="font-size:12px;text-transform:capitalize">'+(b.payment_type||'—')+'</td><td>'+bkStatusBadge(b)+'</td><td><div style="display:flex;gap:6px;flex-wrap:wrap"><a class="btn bo bsm" href="/api/invoice/'+b.id+'?token='+encodeURIComponent(_tok)+'" target="_blank">Invoice</a>'+noShowBtn+'<button class="btn bd bsm" onclick="delBk(\''+b.id+'\')">Delete</button></div></td></tr>';
  }).join('')||'<tr><td colspan="9" style="padding:16px;color:var(--mt)">'+(ABk.length?'No bookings match this filter.':'None yet.')+'</td></tr>';
}
async function markNoShow(id){
  if(!confirm('Mark this booking as No Show? The class credit already used will NOT be refunded.'))return;
  const r=await fetch('/api/bookings/'+id+'/no-show',{method:'PUT'});
  const d=await r.json();
  if(d.ok){ await loadABk(); toast('Booking marked as No Show.','ok'); }
  else toast(readableErrorMessage(d.error,'Failed to update.'),'err');
}
async function delBk(id){ if(!confirm('Delete this booking?'))return; const r=await fetch('/api/bookings/'+id,{method:'DELETE'}); if(!(await checkRes(r))) return; await loadABk(); updateStats(); toast('Booking deleted.'); }

async function reconcilePending(){
  const btn=document.getElementById('reconcile-btn');
  const box=document.getElementById('reconcile-result');
  if(!confirm('This checks every still-pending booking and membership payment directly with Midtrans, and finalizes any that were actually paid. Genuinely unpaid ones are left alone (or marked cancelled if Midtrans reports them expired/denied). Continue?')) return;
  btn.disabled=true; btn.textContent='Checking…';
  box.style.display='block'; box.innerHTML='Checking pending payments against Midtrans — this can take a moment if there are many…';
  try{
    const r=await fetch('/api/admin/reconcile-pending',{method:'POST'});
    const d=await r.json();
    if(!d.ok){ box.textContent=readableErrorMessage(d.error,'We could not complete this check. Please try again.'); box.prepend(Object.assign(document.createElement('strong'),{textContent:'Failed: '})); return; }
    if(!d.scanned){ box.innerHTML='No pending payments found — everything is already settled.'; }
    else{
      const lines=d.results.map(x=>{
        const label = x.outcome==='confirmed' ? '<span style="color:var(--ok,#4a7a48)">✓ confirmed</span>'
          : x.outcome==='cancelled' ? '<span style="color:var(--mt)">cancelled (unpaid/expired)</span>'
          : x.outcome==='check_failed' ? '<span style="color:var(--bad,#a33d3d)">check failed — '+(x.error||'')+'</span>'
          : '<span style="color:var(--mt)">still pending</span>';
        return '<div>'+ (x.type==='membership'?'Membership':'Booking') +' — '+(x.who||'—')+' ('+(x.what||'—')+'): '+label+'</div>';
      }).join('');
      box.innerHTML = '<div style="margin-bottom:10px"><strong>Scanned '+d.scanned+'</strong> — '
        + d.confirmed+' confirmed, '+d.cancelled+' cancelled, '+d.stillPending+' still pending'
        + (d.failed?', '+d.failed+' failed to check':'') + '.</div>' + lines;
      if(d.confirmed){ await Promise.all([loadABk(),loadAMb()]); updateStats(); }
    }
  }catch(e){
    box.innerHTML='<strong style="color:var(--bad,#a33d3d)">Failed:</strong> '+e.message;
  }finally{
    btn.disabled=false; btn.textContent='Check Pending Payments';
  }
}

async function importBookings(input){
  const f=input.files[0]; if(!f) return;
  const form=new FormData(); form.append('file',f);
  try{
    const r=await fetch('/api/bookings/import',{method:'POST',body:form});
    const d=await r.json();
    if(d.ok){ toast(d.imported+' bookings imported successfully.','ok'); await loadABk(); updateStats(); }
    else toast(readableErrorMessage(d.error,'Import failed.'),'err');
  }catch(e){ toast('Failed to upload the file.','err'); }
  input.value='';
}

/* ── MEMBERS (admin only) ── */
let AMPkg=[];
function renderMemberPkgLine(p){
  const left=Math.max(0,p.credits_total-p.credits_used);
  const exp=new Date(p.expires_at).toLocaleDateString('en-US',{day:'numeric',month:'short'});
  const statusLabel=p.computed_status==='active'?'':` <span style="color:${p.computed_status==='depleted'?'#b52b2b':'var(--mt)'}">(${p.computed_status})</span>`;
  return '<div style="margin-bottom:4px">'+p.package_name+statusLabel+' <span style="color:var(--mt)">('+left+' of '+p.credits_total+' left, exp: '+exp+')</span></div>';
}
async function loadAMb(){
  const [r,rp]=await Promise.all([fetch('/api/members'),fetch('/api/member-packages')]);
  AMb=await r.json(); AMPkg=await rp.json();
  renderAMbTable();
}
function renderAMbTable(){
  const b=document.getElementById('mb-body'); if(!b) return;
  const fName=gv('mb-f-name').trim().toLowerCase();
  const rows=fName?AMb.filter(m=>String(m.name||'').toLowerCase().includes(fName)):AMb;

  const countEl=document.getElementById('mb-f-count');
  if(countEl) countEl.textContent = fName ? ('Showing '+rows.length+' of '+AMb.length+' members') : '';

  b.innerHTML=rows.length?rows.map(m=>{
    const j=m.joined?new Date(m.joined).toLocaleDateString('en-US',{day:'numeric',month:'short',year:'numeric'}):'—';
    const memberEmail=String(m.email||'').trim().toLowerCase();
    const pkgs=AMPkg.filter(p=>(p.member_id&&p.member_id===m.id)||String(p.member_email||'').trim().toLowerCase()===memberEmail);
    // BUGFIX (structural, not just a heuristic tweak): this table used to
    // pick and show only ONE package per member — whichever expired
    // soonest. A member can genuinely have more than one package active at
    // the same time (e.g. an older "5 Classes" pack they haven't finished
    // yet, plus a brand-new "10 Classes" pack bought before the first ran
    // out). With only one shown, the OTHER package became completely
    // invisible and uneditable from this table — its credits could never be
    // corrected here, no matter how many times the visible one was edited,
    // because they are different database rows. That's what caused a
    // member whose membership_type said "10 Classes" to only ever show/edit
    // a "5 Classes" package that kept reappearing after being changed: the
    // real 10-class row was simply never being touched.
    // Fix: list EVERY active or depleted package for this member (soonest
    // expiry first, actives before depleted). Package edits are deliberately
    // kept behind the row's single Edit button below so credit changes are
    // not accidental inline actions in this read-only summary column.
    const activeOnes=pkgs.filter(p=>p.computed_status==='active').sort((a,b)=>new Date(a.expires_at)-new Date(b.expires_at));
    const depletedOnes=pkgs.filter(p=>p.computed_status==='depleted').sort((a,b)=>new Date(a.expires_at)-new Date(b.expires_at));
    const visiblePkgs=[...activeOnes,...depletedOnes];
    const pkgCell=visiblePkgs.length?visiblePkgs.map(renderMemberPkgLine).join(''):'<span style="color:var(--mt)">— drop-in —</span>';
    // The "Membership Type" badge lists every currently-active package name
    // (not just one), so it can never show something the row below it
    // doesn't also show and let you edit.
    const membershipTypeLabel=activeOnes.length?activeOnes.map(p=>p.package_name).join(' + '):'drop-in';
    return '<tr><td>'+m.name+'</td><td>'+m.email+'</td><td>'+(m.phone||'—')+'</td><td style="text-transform:capitalize">'+membershipTypeLabel+'</td><td style="font-size:12.5px">'+pkgCell+'</td><td>'+j+'</td><td><div style="display:flex;gap:6px"><button class="btn bo bsm" onclick="openEditMb(\''+m.id+'\')">Edit</button><button class="btn bd bsm" onclick="delMb(\''+m.id+'\')">Delete</button></div></td></tr>';
  }).join(''):'<tr><td colspan="7" style="padding:16px;color:var(--mt)">'+(AMb.length?'No members match this search.':'No members yet.')+'</td></tr>';
}

/* ── EDIT MEMBER + ITS MEMBERSHIP (all changes live behind one Edit button) ── */
function openEditMb(id){
  const m=AMb.find(x=>x.id===id); if(!m) return;
  sv('emb-eid',m.id); sv('emb-name',m.name); sv('emb-email',m.email);
  sv('emb-phone',m.phone||''); sv('emb-mtype',m.membership_type||'drop-in');
  const select=document.getElementById('emb-pkg');
  const memberEmail=String(m.email||'').trim().toLowerCase();
  const pkgs=AMPkg.filter(p=>(p.member_id&&p.member_id===m.id)||String(p.member_email||'').trim().toLowerCase()===memberEmail)
    .sort((a,b)=>({active:0,depleted:1,expired:2,cancelled:3}[a.computed_status]??4)-({active:0,depleted:1,expired:2,cancelled:3}[b.computed_status]??4)||new Date(a.expires_at)-new Date(b.expires_at));
  if(select){
    select.innerHTML='<option value="">Do not edit a package</option>'+pkgs.map(p=>`<option value="${p.id}">${p.package_name} — ${p.credits_total-p.credits_used} left (${p.computed_status})</option>`).join('');
    select.value=pkgs[0]?.id||'';
  }
  loadEditMemberPackage();
  openMo('emb-mo');
}

function loadEditMemberPackage(){
  const id=gv('emb-pkg');
  const p=AMPkg.find(x=>x.id===id);
  const fields=document.getElementById('emb-pkg-fields');
  if(!p){ if(fields) fields.style.display='none'; return; }
  if(fields) fields.style.display='block';
  sv('emb-pkg-id',p.id); sv('emb-pkg-name',p.package_name||''); sv('emb-pkg-price',p.price_paid??0);
  sv('emb-pkg-total',p.credits_total??1); sv('emb-pkg-used',p.credits_used??0);
  sv('emb-pkg-expires',p.expires_at?new Date(p.expires_at).toISOString().slice(0,10):'');
  const pay=document.getElementById('emb-pkg-payment');
  if(pay) pay.value=['manual','cash','bank_transfer','qris_offline','online'].includes(p.payment_type)?p.payment_type:'manual';
  const status=document.getElementById('emb-pkg-status');
  if(status) status.value=['active','cancelled','expired'].includes(p.status)?p.status:'active';
}

async function saveEditMb(){
  const id=gv('emb-eid');
  const memberBody={name:gv('emb-name'),email:gv('emb-email'),phone:gv('emb-phone'),membership_type:gv('emb-mtype')};
  if(!memberBody.name||!memberBody.email){ toast('Name and email are required.','err'); return; }
  const packageId=gv('emb-pkg');
  let packageBody=null;
  if(packageId){
    const total=Number(gv('emb-pkg-total')), used=Number(gv('emb-pkg-used')), price=Number(gv('emb-pkg-price'));
    if(!gv('emb-pkg-name')||!gv('emb-pkg-expires')){toast('Package name and expiry date are required.','err');return;}
    if(!Number.isInteger(total)||total<1||!Number.isInteger(used)||used<0||used>total||!Number.isInteger(price)||price<0){toast('Enter valid package credits and price values.','err');return;}
    packageBody={package_name:gv('emb-pkg-name'),price_paid:price,credits_total:total,credits_used:used,
      expires_at:gv('emb-pkg-expires')+'T23:59:59',payment_type:document.getElementById('emb-pkg-payment')?.value||'manual',
      status:document.getElementById('emb-pkg-status')?.value||'active'};
  }
  const btn=document.getElementById('emb-save-btn');
  if(btn){if(btn.disabled)return;btn.disabled=true;btn.textContent='Saving…';}
  try{
    const r=await fetch('/api/members/'+id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(memberBody)});
    if(!(await checkRes(r))) return;
    if(packageBody){
      const rp=await fetch('/api/member-packages/'+packageId,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(packageBody)});
      if(!(await checkRes(rp))){await loadAMb();return;}
    }
    closeMo('emb-mo'); await loadAMb(); updateStats(); toast(packageBody?'Member and membership updated.':'Member updated.','ok');
  }catch(e){toast('Could not save the changes.','err');}
  finally{if(btn){btn.disabled=false;btn.textContent='Save Changes';}}
}

async function deleteEditedMemberPackage(){
  const id=gv('emb-pkg'); if(!id) return;
  if(!confirm('Remove this membership entirely? This cannot be undone.')) return;
  const r=await fetch('/api/member-packages/'+id,{method:'DELETE'});
  if(!(await checkRes(r))) return;
  closeMo('emb-mo'); await loadAMb(); updateStats(); toast('Membership removed.');
}

async function delMb(id){ if(!confirm('Delete this member?'))return; const r=await fetch('/api/members/'+id,{method:'DELETE'}); if(!(await checkRes(r))) return; await loadAMb(); updateStats(); toast('Member deleted.'); }

async function importMembers(input){
  const f=input.files[0]; if(!f) return;
  const form=new FormData(); form.append('file',f);
  try{
    const r=await fetch('/api/members/import',{method:'POST',body:form});
    const d=await r.json();
    if(d.ok){ toast(d.imported+' members imported successfully.','ok'); await loadAMb(); updateStats(); }
    else toast(readableErrorMessage(d.error,'Import failed.'),'err');
  }catch(e){ toast('Failed to upload the file.','err'); }
  input.value='';
}

/* ── CLASSES (admin & instructor) ── */
async function loadACls(){
  const r=await fetch('/api/classes');
  if(!(await checkRes(r))){ ACls=[]; return; }
  let data;
  try{ data=await r.json(); }catch(e){ ACls=[]; toast('Class list could not be read. Please refresh and try again.','err'); return; }
  if(!Array.isArray(data)){ ACls=[]; toast(readableErrorMessage(data,'Class list could not be read. Please refresh and try again.'),'err'); return; }
  ACls=data;
  const b=document.getElementById('cls-body'); if(!b) return;
  b.innerHTML=ACls.map(c=>{
    const priceLabel = (c.price && c.price>0) ? fmtRp(c.price) : '<span style="color:#a33d3d">⚠ Not set</span>';
    const description=String(c.description||'').trim();
    const descPreview=description.replace(/\s+/g,' ').slice(0,180);
    const descCell=descPreview
      ? '<div class="cls-desc-cell" title="'+escHtml(description)+'">'+escHtml(descPreview)+(description.length>180?'…':'')+'</div>'
      : '<div class="cls-desc-cell is-empty">No description yet</div>';
    return '<tr><td><strong>'+escHtml(c.name||'—')+'</strong></td><td>'+descCell+'</td><td>'+escHtml(c.instructor||'—')+'</td><td>'+escHtml(c.level||'—')+'</td><td>'+escHtml(c.duration||'—')+'</td><td>'+priceLabel+'</td><td>'+escHtml(c.capacity??'—')+'</td><td><div style="display:flex;gap:6px"><button class="btn bo bsm" onclick="openEditCls(\''+escHtml(c.id)+'\')">Edit</button><button class="btn bd bsm" onclick="delCls(\''+escHtml(c.id)+'\')">Delete</button></div></td></tr>';
  }).join('');
}
function syncClassDescriptionMeta(){
  const value=gv('cls-desc');
  st('cls-desc-count',value.length.toLocaleString('en-US')+' / 5,000 characters');
  st('cls-desc-preview',value||'The customer-facing description will appear here.');
}
function openClsMo(){ st('cls-mo-t','Add Class'); st('cls-edit-context','New class: add the description customers will see on the Classes page and booking checkout.'); st('cls-save-btn','Save Class'); sv('cls-eid','');sv('cls-name','');sv('cls-inst','');sv('cls-dur','');sv('cls-cap','');sv('cls-desc','');sv('cls-price',''); document.getElementById('cls-lv').value='All Levels'; syncClassDescriptionMeta(); openMo('cls-mo'); }
function openEditCls(id){
  const c=ACls.find(x=>x.id===id); if(!c) return;
  st('cls-mo-t','Edit Class'); st('cls-edit-context','Editing: '+(c.name||'this class')+'. Changes to the description appear on the Classes page and booking checkout.'); st('cls-save-btn','Save Class Changes'); sv('cls-eid',c.id);sv('cls-name',c.name);sv('cls-inst',c.instructor);
  document.getElementById('cls-lv').value=c.level;sv('cls-dur',c.duration);sv('cls-cap',c.capacity);sv('cls-desc',c.description||'');
  // Leave the price field blank rather than silently pre-filling 85000 when
  // no price is set — pre-filling made it look like a real saved value, so
  // an admin who didn't touch the field would unintentionally lock the
  // class's price at 85000 on save. This is what caused bookings to keep
  // charging Rp85,000 even after the studio set the real price elsewhere.
  sv('cls-price', c.price && c.price>0 ? c.price : '');
  syncClassDescriptionMeta();
  openMo('cls-mo');
}
async function saveCls(){
  const id=gv('cls-eid');
  const priceRaw=gv('cls-price');
  const price=parseInt(priceRaw,10);
  if(!priceRaw || !Number.isFinite(price) || price<=0){
    toast('Please enter a valid price greater than 0 — it will not default to any placeholder value.','err');
    return;
  }
  const body={name:gv('cls-name'),instructor:gv('cls-inst'),level:document.getElementById('cls-lv').value,duration:gv('cls-dur'),capacity:parseInt(gv('cls-cap'))||12,description:gv('cls-desc'),price};
  if(!body.name||!body.instructor){ toast('Name and instructor are required.','err'); return; }
  const btn=document.getElementById('cls-save-btn');
  if(btn) btn.disabled=true;
  try{
    const r = id
      ? await fetch('/api/classes/'+id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      : await fetch('/api/classes',    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!(await checkRes(r))) return;
    closeMo('cls-mo'); await loadACls(); updateStats(); toast('Class saved.','ok');
  }catch(e){ toast(readableErrorMessage(e,'Could not save the class. Please try again.'),'err'); }
  finally{ if(btn) btn.disabled=false; }
}
async function delCls(id){
  if(!confirm('Delete this class?'))return;
  const r=await fetch('/api/classes/'+id,{method:'DELETE'});
  if(!(await checkRes(r))) return;
  await loadACls(); updateStats(); toast('Class deleted.');
}

/* ── SCHEDULE (admin & instructor) ── */
const DAY_O=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
const SCH_DOW=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
async function loadASch(){
  const r=await fetch('/api/schedule');
  ASch=await r.json();
  const c=document.getElementById('sch-list'); if(!c) return;
  const dated=ASch.filter(s=>s.session_date);
  const legacy=ASch.filter(s=>!s.session_date);
  const groups={};
  dated.forEach(s=>{ (groups[s.session_date] ||= []).push(s); });
  const keys=Object.keys(groups).sort();
  let html=keys.map(date=>{
    const rows=groups[date].sort((a,b)=>a.time.localeCompare(b.time));
    const label=new Date(date+'T00:00:00').toLocaleDateString('en-US',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
    return `<div style="margin-bottom:20px"><div class="day-lbl">${label}</div><div class="tw"><table class="tbl"><thead><tr><th>Time</th><th>Class</th><th>Instructor</th><th>Price</th><th>Left</th><th></th></tr></thead><tbody>${rows.map(s=>`<tr><td style="font-weight:600">${s.time}</td><td>${s.className||'—'}</td><td>${s.instructor||'—'}</td><td>${fmtRp(s.price)}</td><td>${s.slots}</td><td><div style="display:flex;gap:6px"><button class="btn bo bsm" onclick="openEditSch('${s.id}')">Edit</button><button class="btn bd bsm" onclick="delSch('${s.id}')">Delete</button></div></td></tr>`).join('')}</tbody></table></div></div>`;
  }).join('');
  if(legacy.length){
    html += `<div style="margin-top:28px;padding:14px;border:1px solid var(--ln);border-radius:12px"><strong>Legacy weekly sessions</strong><p class="sm" style="margin:6px 0 10px">These old entries have no exact date. Edit each one and assign a date. New sessions never repeat automatically.</p>${DAY_O.map(day=>{ const rows=legacy.filter(s=>s.day===day).sort((a,b)=>a.time.localeCompare(b.time)); if(!rows.length)return ''; return `<div style="margin-top:10px"><div class="day-lbl">${day}</div><div class="tw"><table class="tbl"><tbody>${rows.map(s=>`<tr><td>${s.time}</td><td>${s.className||'—'}</td><td>${s.instructor||'—'}</td><td>${fmtRp(s.price)}</td><td>${s.slots}</td><td><button class="btn bo bsm" onclick="openEditSch('${s.id}')">Edit & assign date</button></td></tr>`).join('')}</tbody></table></div></div>`; }).join('')}</div>`;
  }
  c.innerHTML=html||'<p style="color:var(--mt);padding:16px">No schedule yet.</p>';
}
function setTodayScheduleDate(){
  const d=new Date();
  sv('sch-date-picker', d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'));
  syncSchDayFromDate();
}
function updateSchDayHint(dayName){
  const h=document.getElementById('sch-day-hint');
  if(h) h.textContent = dayName ? `This session is scheduled only for ${dayName}. It will not repeat automatically.` : 'Choose the exact calendar date. Sessions do not repeat automatically.';
}
function syncSchDayFromDate(){
  const v=gv('sch-date-picker'); if(!v) return;
  const d=new Date(v+'T00:00:00');
  sv('sch-day', SCH_DOW[d.getDay()]);
  updateSchDayHint(SCH_DOW[d.getDay()]);
}
function openSchMo(){
  const sel=document.getElementById('sch-cls'); if(sel) sel.innerHTML=ACls.map(c=>`<option value="${c.id}">${c.name}</option>`).join('');
  st('sch-mo-t','Add Session'); sv('sch-eid','');sv('sch-time','');sv('sch-slots','');
  setTodayScheduleDate();
  openMo('sch-mo');
}
function openEditSch(id){
  const s=ASch.find(x=>x.id===id); if(!s) return;
  const sel=document.getElementById('sch-cls'); if(sel) sel.innerHTML=ACls.map(c=>`<option value="${c.id}" ${((c.id===s.class_id||c.id===s.classId)?'selected':'')}>${c.name}</option>`).join('');
  st('sch-mo-t','Edit Session'); sv('sch-eid',s.id); sv('sch-time',s.time); sv('sch-slots',s.slots);
  sv('sch-date-picker', s.session_date || '');
  sv('sch-day', s.day || '');
  if(s.session_date) syncSchDayFromDate(); else updateSchDayHint(s.day || '');
  openMo('sch-mo');
}
async function saveSch(){
  const eid=gv('sch-eid');
  const session_date=gv('sch-date-picker');
  const body={session_date,day:gv('sch-day'),time:gv('sch-time'),class_id:document.getElementById('sch-cls').value,slots:parseInt(gv('sch-slots'))||12};
  if(!session_date){ toast('Please choose a session date.','err'); return; }
  if(!body.time){ toast('Please enter a time.','err'); return; }
  const r=eid
    ? await fetch('/api/schedule/'+eid,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    : await fetch('/api/schedule',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!(await checkRes(r))) return;
  closeMo('sch-mo'); await loadASch(); updateStats(); toast('Session saved.','ok');
}
async function delSch(id){
  if(!confirm('Delete this session?'))return;
  const r=await fetch('/api/schedule/'+id,{method:'DELETE'});
  if(!(await checkRes(r))) return;
  await loadASch(); updateStats(); toast('Session deleted.');
}

/* ── MANUAL MEMBER MEMBERSHIP ── */
async function openManualPkgMo(){
  try{
    // Refresh the source lists before opening so this button always works even
    // when the admin panel was loaded from a cached/older state.
    await Promise.all([loadAMb(), loadAMsh()]);
    const ms=document.getElementById('mp-member'), ps=document.getElementById('mp-package');
    if(ms) ms.innerHTML=AMb.map(m=>`<option value="${m.id}">${m.name} — ${m.email || m.phone || 'no contact'}</option>`).join('');
    if(ps) ps.innerHTML=AMsh.map(p=>`<option value="${p.id}">${p.name} — ${fmtRp(p.price)}</option>`).join('');
    if(!AMb.length){ toast('Belum ada member yang bisa dipilih. Tambahkan member terlebih dahulu.','err'); return; }
    if(!AMsh.length){ toast('Belum ada membership package. Buat package terlebih dahulu.','err'); return; }
    const d=new Date();
    sv('mp-start',d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'));
    sv('mp-used','0');
    prefillManualPackage();
    openMo('manual-pkg-mo');
  }catch(e){
    console.error('openManualPkgMo:',e);
    toast('Tidak dapat membuka form membership manual. Silakan refresh halaman admin.','err');
  }
}
function prefillManualPackage(){
  const p=AMsh.find(x=>x.id===gv('mp-package')); if(!p)return;
  sv('mp-price',p.price||0); sv('mp-credits',p.credits||1); sv('mp-validity',p.validity_days||30);
  const h=document.getElementById('mp-hint');
  if(h) h.textContent=`Default: ${p.credits||1} credits · ${p.validity_days||30} days. You can override these for this manual sale.`;
}
async function saveManualPkg(){
  const body={member_id:gv('mp-member'),package_id:gv('mp-package'),start_date:gv('mp-start'),price_paid:gv('mp-price'),credits_total:gv('mp-credits'),credits_used:gv('mp-used'),validity_days:gv('mp-validity'),payment_type:gv('mp-payment')};
  if(!body.member_id||!body.package_id||!body.start_date){toast('Member, package and start date are required.','err');return;}
  // BUGFIX: this is the actual cause of members ending up with a dozen-plus
  // duplicate manual packages (found in production data — one member had 13
  // identical "5 Classes" packages all added on the same day). Nothing
  // stopped this button from being clicked — or the "Activate Membership"
  // click registering twice on a slow connection — more than once before
  // the modal closed, and every click fired its own independent, full
  // insert with no idempotency check on the server side (unlike online
  // payments, a manual sale has no orderId to de-duplicate by). Disabling
  // the button for the duration of the request, and bailing out immediately
  // if a save is already in flight, closes this off at the source.
  const btn=document.getElementById('mp-save-btn');
  if(btn){ if(btn.disabled) return; btn.disabled=true; btn.textContent='Saving…'; }
  try{
    const r=await fetch('/api/member-packages/manual',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const d=await r.json();
    if(!r.ok||!d.ok){toast(readableErrorMessage(d.error,'Could not activate membership.'),'err');return;}
    closeMo('manual-pkg-mo'); await loadAMb(); updateStats(); toast('Membership added to member successfully.','ok');
  }catch(e){toast('Could not activate membership.','err');}
  finally{ if(btn){ btn.disabled=false; btn.textContent='Activate Membership'; } }
}

/* ── MEMBERSHIP PACKAGES (admin only) ── */
async function loadAMsh(){
  const r=await fetch('/api/memberships'); AMsh=await r.json();
  const b=document.getElementById('msh-body'); if(!b) return;
  b.innerHTML=AMsh.length?AMsh.map(m=>{
    const feats=(m.features||[]).slice(0,2).join(', ')+(m.features&&m.features.length>2?'...':'');
    return '<tr><td>'+m.name+'</td><td>'+fmtRp(m.price)+'</td><td>'+(m.duration||'—')+'</td><td style="font-size:12px;color:var(--mt)">'+feats+'</td><td><div style="display:flex;gap:6px"><button class="btn bo bsm" onclick="openEditMsh(\''+m.id+'\')">Edit</button><button class="btn bd bsm" onclick="delMsh(\''+m.id+'\')">Delete</button></div></td></tr>';
  }).join(''):'<tr><td colspan="5" style="padding:16px;color:var(--mt)">No packages yet. Add a membership package.</td></tr>';
}
function openMshMo(){ st('msh-mo-t','Add Package'); sv('msh-eid','');sv('msh-name','');sv('msh-price','');sv('msh-duration','');sv('msh-credits','');sv('msh-validity','');sv('msh-feats',''); openMo('msh-mo'); }
function openEditMsh(id){
  const m=AMsh.find(x=>x.id===id); if(!m) return;
  st('msh-mo-t','Edit Package'); sv('msh-eid',m.id); sv('msh-name',m.name); sv('msh-price',m.price); sv('msh-duration',m.duration);
  sv('msh-credits',m.credits||1); sv('msh-validity',m.validity_days||30); sv('msh-feats',(m.features||[]).join('\n'));
  openMo('msh-mo');
}
async function saveMsh(){
  const id=gv('msh-eid');
  const price=Number(gv('msh-price')),credits=Number(gv('msh-credits')),validity=Number(gv('msh-validity'));
  if(!gv('msh-name')||!Number.isInteger(price)||price<=0||!Number.isInteger(credits)||credits<=0||!Number.isInteger(validity)||validity<=0){
    toast('Package name, price, credits and validity must all be valid positive values.','err'); return;
  }
  const body={name:gv('msh-name'),price,duration:gv('msh-duration'),
    credits, validity_days:validity,
    features:gv('msh-feats').split('\n').map(s=>s.trim()).filter(Boolean)};
  const r = id
    ? await fetch('/api/memberships/'+id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    : await fetch('/api/memberships',    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!(await checkRes(r))) return;
  closeMo('msh-mo'); await loadAMsh(); toast('Package saved.','ok');
}
async function delMsh(id){
  if(!confirm('Delete this package?'))return;
  const r=await fetch('/api/memberships/'+id,{method:'DELETE'});
  if(!(await checkRes(r))) return;
  await loadAMsh(); toast('Package deleted.');
}

/* ── FEEDBACK (admin only) ── */
async function loadAFb(){
  const r=await fetch('/api/feedback'); AFb=await r.json();
  const c=document.getElementById('fb-list'); if(!c) return;
  if(!AFb.length){ c.innerHTML='<p style="color:var(--mt);padding:20px">No feedback yet.</p>'; return; }
  const typeColor={criticism:'#b52b2b',suggestion:'#9C6B3D',question:'#5D3A24',compliment:'#4a7a48'};
  c.innerHTML=AFb.map(f=>{
    const stars=f.rating?'★'.repeat(f.rating)+'☆'.repeat(5-f.rating):'';
    const date=f.created_at?new Date(f.created_at).toLocaleString('en-US',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
    const unreadStyle=f.status==='unread'?'border-left:3px solid var(--p)':'border-left:3px solid transparent';
    return '<div style="background:var(--wh);border:1px solid var(--ln);'+unreadStyle+';padding:20px;margin-bottom:12px">'+
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px;flex-wrap:wrap;gap:8px">'+
      '<div>'+
        '<strong style="font-family:var(--fd);font-size:17px">'+f.name+'</strong> '+
        '<span style="font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:'+(typeColor[f.type]||'var(--mt)')+';border:1px solid '+(typeColor[f.type]||'var(--mt)')+';padding:2px 8px;margin-left:8px">'+f.type+'</span>'+
        (stars?'<span style="color:var(--a);margin-left:8px;font-size:14px">'+stars+'</span>':'')+
      '</div>'+
      '<span class="sm">'+date+'</span>'+
      '</div>'+
      (f.email?'<p class="sm" style="margin-bottom:8px">'+f.email+'</p>':'')+
      '<p style="font-size:14px;color:var(--mt);line-height:1.7;margin-bottom:12px">'+f.message+'</p>'+
      '<div style="display:flex;gap:8px">'+
        (f.status==='unread'?'<button class="btn bo bsm" onclick="markFbRead(\''+f.id+'\')">Mark as Read</button>':'')+
        '<button class="btn bd bsm" onclick="delFb(\''+f.id+'\')">Delete</button>'+
      '</div>'+
    '</div>';
  }).join('');
}
async function markFbRead(id){ await fetch('/api/feedback/'+id+'/read',{method:'PUT'}); await loadAFb(); updateStats(); }
async function delFb(id){ if(!confirm('Delete this feedback?'))return; const r=await fetch('/api/feedback/'+id,{method:'DELETE'}); if(!(await checkRes(r))) return; await loadAFb(); updateStats(); toast('Feedback deleted.'); }

/* ── MANAGE STAFF — Admin & Instructor (admin only) ── */
async function loadAStaff(){
  const r=await fetch('/api/staff'); AStaff=await r.json();
  const b=document.getElementById('staff-body'); if(!b) return;
  b.innerHTML=AStaff.length?AStaff.map(s=>{
    const roleLabel = s.role==='admin' ? 'Administrator' : 'Instructor';
    const roleBadge = s.role==='admin' ? 'b-ok' : 'b-pend';
    const statusLabel = s.status==='active' ? 'Active' : 'Inactive';
    return '<tr><td>'+s.name+'</td><td>'+s.username+'</td><td>'+(s.email||'—')+'</td>'+
      '<td><span class="badge '+roleBadge+'">'+roleLabel+'</span></td>'+
      '<td>'+(s.specialty||'—')+'</td>'+
      '<td>'+statusLabel+'</td>'+
      '<td><div style="display:flex;gap:6px">'+
        '<button class="btn bo bsm" onclick="openEditStaff(\''+s.id+'\')">Edit</button>'+
        '<button class="btn bd bsm" onclick="delStaff(\''+s.id+'\')">Delete</button>'+
      '</div></td></tr>';
  }).join(''):'<tr><td colspan="7" style="padding:16px;color:var(--mt)">No staff yet. Add an instructor account for your team.</td></tr>';
}
function openStaffMo(){
  st('staff-mo-t','Add Staff Account'); sv('staff-eid','');sv('staff-name','');sv('staff-username','');sv('staff-email','');sv('staff-pass','');sv('staff-specialty','');sv('staff-bio','');
  document.getElementById('staff-role').value='instructor';
  document.getElementById('staff-pass-hint').textContent='Password for the first login.';
  openMo('staff-mo');
}
function openEditStaff(id){
  const s=AStaff.find(x=>x.id===id); if(!s) return;
  st('staff-mo-t','Edit Staff Account'); sv('staff-eid',s.id); sv('staff-name',s.name); sv('staff-username',s.username);
  sv('staff-email',s.email||''); sv('staff-pass',''); sv('staff-specialty',s.specialty||''); sv('staff-bio',s.bio||'');
  document.getElementById('staff-role').value=s.role;
  document.getElementById('staff-pass-hint').textContent='Leave blank to keep the current password.';
  openMo('staff-mo');
}
async function saveStaff(){
  const id=gv('staff-eid');
  const body={
    name:gv('staff-name'), username:gv('staff-username'), email:gv('staff-email'),
    role:document.getElementById('staff-role').value,
    specialty:gv('staff-specialty'), bio:gv('staff-bio'),
  };
  const pw=gv('staff-pass');
  if(pw) body.password=pw;

  if(!body.name||!body.username){ toast('Name and username are required.','err'); return; }
  if(!id && !pw){ toast('Password is required for a new account.','err'); return; }

  if(id){
    const r=await fetch('/api/staff/'+id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const d=await r.json();
    if(!d.ok){ toast(readableErrorMessage(d.error,'Failed to save.'),'err'); return; }
  } else {
    const r=await fetch('/api/staff',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const d=await r.json();
    if(!d.ok){ toast(readableErrorMessage(d.error,'Failed to save.'),'err'); return; }
  }
  closeMo('staff-mo'); await loadAStaff(); toast('Staff account saved.','ok');
}
async function delStaff(id){
  if(!confirm('Delete this staff account? It will no longer be able to sign in.'))return;
  const r=await fetch('/api/staff/'+id,{method:'DELETE'});
  if(!(await checkRes(r))) return;
  await loadAStaff(); toast('Staff account deleted.');
}

/* ── SYSTEM STATUS (admin only) ── */
async function loadSysStatus(){
  if(!isAdminRole()) return;
  try{
    const r=await fetch('/api/status'); const d=await r.json();
    const db=document.getElementById('adm-db'); if(db) db.textContent=d.supabase?'DB: Supabase':'DB: Local';
    const mt=document.getElementById('adm-mt'); if(mt) mt.textContent=d.midtrans?'Payment: Midtrans '+d.midtransEnv:'Payment: Simulation';

    const ss=document.getElementById('sys-stat');
    if(ss) ss.innerHTML='<div>Database: <strong>'+(d.supabase?'Supabase ☁':'Unavailable')+'</strong></div>'+
      '<div>Payment: <strong>'+(d.midtrans?'Midtrans '+d.midtransEnv:'Simulation Mode')+'</strong></div>'+
      '<div style="margin-top:10px;font-size:12px">'+(d.midtrans?'Real payments are active via Midtrans.':'Bookings are confirmed automatically without real payment. Configure .env for Midtrans.')+'</div>';

    const mts=document.getElementById('mt-status');
    if(mts) mts.innerHTML='<div>Status: <strong style="color:'+(d.midtrans?'var(--ok)':'var(--a)')+'">'+(d.midtrans?'✓ Connected':'✗ Not configured')+'</strong></div>'+
      '<div>Environment: <strong>'+(d.midtransEnv||'—')+'</strong></div>'+
      '<div style="margin-top:8px;font-size:12px">'+(d.midtrans?'Customer payments will be processed via Midtrans Snap.':'Bookings currently use simulation mode (confirmed instantly without real payment).')+'</div>';
  }catch(e){}
}

/* ── SECTION SWITCH ── */
/* ── MONTHLY REPORTS ── */
function initReport(){
  const now=new Date();
  const mEl=document.getElementById('rpt-month');
  const yEl=document.getElementById('rpt-year');
  if(mEl&&!mEl.dataset.init){mEl.value=now.getMonth()+1;mEl.dataset.init='1';}
  if(yEl&&!yEl.value) yEl.value=now.getFullYear();
}

async function loadReport(){
  const m=document.getElementById('rpt-month')?.value;
  const y=document.getElementById('rpt-year')?.value;
  if(!m||!y){toast('Please select a month and year.','err');return;}
  const r=await fetch(`/api/reports/monthly?month=${m}&year=${y}`);
  const d=await r.json();
  const hint=document.getElementById('rpt-hint');
  if(hint) hint.style.display='none';
  document.getElementById('rpt-result').style.display='block';
  st('rpt-total',d.summary.totalBookings);
  st('rpt-conf',d.summary.confirmed);
  st('rpt-canc',d.summary.cancelled);
  st('rpt-rev',fmtRp(d.summary.revenue));
  const clsB=document.getElementById('rpt-classes');
  if(clsB) clsB.innerHTML=d.topClasses.length
    ?d.topClasses.map(c=>`<tr><td>${c.name}</td><td style="font-weight:600">${c.count}</td></tr>`).join('')
    :'<tr><td colspan="2" style="padding:14px;color:var(--mt)">No data.</td></tr>';
  const dayB=document.getElementById('rpt-daily');
  if(dayB) dayB.innerHTML=d.dailyData.length
    ?d.dailyData.map(x=>{const dt=new Date(x.date);const lbl=dt.toLocaleDateString('en-US',{day:'numeric',month:'short'});return`<tr><td>${lbl}</td><td>${x.bookings}</td><td>${fmtRp(x.revenue)}</td></tr>`;}).join('')
    :'<tr><td colspan="3" style="padding:14px;color:var(--mt)">No data.</td></tr>';
}

function exportReport(){
  const m=document.getElementById('rpt-month')?.value;
  const y=document.getElementById('rpt-year')?.value;
  if(!m||!y){toast('Please select a month and year.','err');return;}
  downloadWithAuth(`/api/reports/monthly/excel?month=${m}&year=${y}`, `report-${m}-${y}.xlsx`);
}

/* ── EMAIL STATUS ── */
async function loadEmailStatus(){
  try{
    const r=await fetch('/api/status');const d=await r.json();
    const el=document.getElementById('email-status');
    if(el) el.innerHTML=d.email
      ?`<div>Status: <strong style="color:var(--ok)">✓ Active</strong></div><div style="font-size:12px;margin-top:8px">Booking confirmation, reminder, and cancellation notification emails are active.</div>`
      :`<div>Status: <strong style="color:var(--a)">✗ Not configured</strong></div><div style="font-size:12px;margin-top:8px">Fill in EMAIL_HOST, EMAIL_USER, and EMAIL_PASS in .env to enable automatic email notifications.</div>`;
  }catch(e){}
}

/* ── REMINDERS ── */
async function sendReminders(){
  const btn=document.querySelector('[onclick="sendReminders()"]');
  if(btn){btn.textContent='Sending...';btn.disabled=true;}
  try{
    const r=await fetch('/api/reminders/send',{method:'POST'});
    const d=await r.json();
    const res=document.getElementById('reminder-result');
    if(d.ok){
      if(res) res.textContent=`Done: ${d.sent} emails sent${d.failed>0?', '+d.failed+' failed':''}.`;
      toast(`${d.sent} reminders sent.`,'ok');
    }else{
      if(res) res.textContent=d.reason||'Failed to send reminders.';
      toast(d.reason||'Failed.','err');
    }
  }catch(e){toast('Connection error.','err');}
  finally{if(btn){btn.textContent='Send Reminders Now';btn.disabled=false;}}
}

/* ── ANALYTICS CHART HELPERS (axis scale, grid, tooltip) ── */
// Rounds the max value up to a "nice" number (1/2/2.5/5 x 10^n) and returns
// evenly spaced ticks so the Y axis reads 0, 25M, 50M, 75M ... not random values.
function niceScale(maxVal, target){
  target = target || 4;
  const max = Math.max(0, Number(maxVal) || 0);
  if(max === 0) return { max: 4, step: 1, ticks: [0,1,2,3,4] };
  const rough = max / target;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const frac = rough / pow;
  const mult = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
  const step = mult * pow;
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for(let v = 0; v <= top + step / 1000; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { max: top, step, ticks };
}
function fmtCompact(n){
  n = Number(n) || 0;
  const a = Math.abs(n);
  const trim = x => String(+x.toFixed(1));
  if(a >= 1e9) return trim(n / 1e9) + 'B';
  if(a >= 1e6) return trim(n / 1e6) + 'M';
  if(a >= 1e3) return trim(n / 1e3) + 'K';
  return String(Math.round(n));
}
function escHtml(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

let _chartTip = null;
function chartTipEl(){
  if(!_chartTip){
    _chartTip = document.createElement('div');
    _chartTip.className = 'ch-tip';
    document.body.appendChild(_chartTip);
  }
  return _chartTip;
}
function showChartTip(e){
  const col = e.currentTarget, tip = chartTipEl();
  tip.innerHTML = '<div class="ch-tip-h">' + col.dataset.label + '</div><div class="ch-tip-v">' + col.dataset.value + '</div>' +
    (col.dataset.sub ? '<div class="ch-tip-s">' + col.dataset.sub + '</div>' : '');
  tip.classList.add('on');
  const r = col.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
  let x = r.left + r.width / 2 - tw / 2;
  x = Math.max(8, Math.min(x, window.innerWidth - tw - 8));
  let y = r.top - th - 10;
  if(y < 8) y = r.bottom + 10;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}
function hideChartTip(){ if(_chartTip) _chartTip.classList.remove('on'); }

/* Vertical bar chart with Y-axis scale + gridlines.
   items: [{label, value, sub?}]   opts: {fmtAxis, fmtValue, alt, highlightLast, emptyText} */
function renderBarChart(el, items, opts){
  if(!el) return;
  opts = opts || {};
  const fmtAxis = opts.fmtAxis || fmtCompact;
  const fmtValue = opts.fmtValue || (v => String(v));
  if(!items || !items.length){
    el.className = 'chart';
    el.innerHTML = '<p class="sm" style="padding:10px 0">' + (opts.emptyText || 'No data yet.') + '</p>';
    return;
  }
  const sc = niceScale(Math.max(...items.map(i => i.value)), 4);
  const dense = items.length > 14;
  const showVals = items.length <= 12;
  const labelEvery = items.length > 18 ? 3 : items.length > 10 ? 2 : 1;
  const lastIdx = items.length - 1;
  const grid = sc.ticks.slice().reverse().map(t =>
    '<div class="ch-gl' + (t === 0 ? ' base' : '') + '" style="bottom:' + (t / sc.max * 100) + '%"></div>').join('');
  const axis = sc.ticks.slice().reverse().map(t =>
    '<span style="bottom:' + (t / sc.max * 100) + '%">' + fmtAxis(t) + '</span>').join('');
  const cols = items.map((it, i) => {
    const h = it.value > 0 ? Math.max(1.5, it.value / sc.max * 100) : 0;
    const cls = 'ch-bar' + (opts.alt ? ' alt' : '') + (opts.highlightLast && i === lastIdx ? ' cur' : '');
    const lab = ((lastIdx - i) % labelEvery === 0) ? escHtml(it.label) : '';
    return '<div class="ch-col" data-label="' + escHtml(it.label) + '" data-value="' + escHtml(fmtValue(it.value)) + '"' +
      (it.sub ? ' data-sub="' + escHtml(it.sub) + '"' : '') + '>' +
      '<div class="ch-barwrap">' +
        (showVals && it.value > 0 ? '<span class="ch-val">' + escHtml(fmtAxis(it.value)) + '</span>' : '') +
        '<div class="' + cls + '" style="height:' + h + '%"></div>' +
      '</div>' +
      '<div class="ch-x' + (dense ? ' sm' : '') + '">' + lab + '</div>' +
    '</div>';
  }).join('');
  el.className = 'chart';
  el.innerHTML = '<div class="ch-y">' + axis + '</div>' +
    '<div class="ch-plot"><div class="ch-grid">' + grid + '</div><div class="ch-cols">' + cols + '</div></div>';
  el.querySelectorAll('.ch-col').forEach(c => {
    c.addEventListener('mouseenter', showChartTip);
    c.addEventListener('mousemove', showChartTip);
    c.addEventListener('mouseleave', hideChartTip);
    c.addEventListener('touchstart', showChartTip, {passive:true});
  });
}

/* Horizontal ranked bars with a shared 0 → max scale footer. */
function renderHBars(el, rows, opts){
  if(!el) return;
  opts = opts || {};
  const fmtValue = opts.fmtValue || (v => String(v));
  if(!rows || !rows.length){ el.innerHTML = '<p class="sm" style="padding:10px 0">No data yet.</p>'; return; }
  const sc = niceScale(Math.max(...rows.map(r => r.value)), 4);
  const rowsHtml = rows.map((r, i) =>
    '<div class="hb-row" title="' + escHtml(r.label) + ': ' + escHtml(fmtValue(r.value)) + '">' +
      '<div class="hb-rank">' + (i + 1) + '</div>' +
      '<div class="hb-main">' +
        '<div class="hb-top"><span class="hb-label"' + (r.cap ? ' style="text-transform:capitalize"' : '') + '>' + escHtml(r.label) + '</span>' +
        '<span class="hb-val">' + escHtml(fmtValue(r.value)) + '</span></div>' +
        '<div class="hb-track"><div class="hb-fill" style="width:' + (r.value / sc.max * 100) + '%"></div></div>' +
      '</div>' +
    '</div>').join('');
  const scale = '<div class="hb-scale"><div class="hb-rank"></div><div class="hb-ticks">' +
    sc.ticks.map(t => '<span>' + (opts.fmtAxis || fmtCompact)(t) + '</span>').join('') + '</div></div>';
  el.innerHTML = '<div class="hb">' + rowsHtml + scale + '</div>';
}

/* ── ANALYTICS (admin only) ── */
let _anLoaded=false;
let _anData=null;
let _anPeriod='monthly';
function setAnalyticsPeriod(period){
  _anPeriod=period;
  const mBtn=document.getElementById('an-period-monthly'), wBtn=document.getElementById('an-period-weekly');
  if(mBtn) mBtn.classList.toggle('active',period==='monthly');
  if(wBtn) wBtn.classList.toggle('active',period==='weekly');
  renderRevenueChart();
}
function renderRevenueChart(){
  if(!_anData) return;
  const d=_anData;
  const isWeekly=_anPeriod==='weekly';
  const series=isWeekly?d.weekly12:d.monthly12;
  const ttl=document.getElementById('an-rev-chart-ttl');
  if(ttl) ttl.textContent=isWeekly?'Revenue — Last 12 Weeks':'Revenue — Last 12 Months';

  const growEl=document.getElementById('an-rev-grow');
  if(growEl){
    if(d.summary.filteredRange!=null){
      growEl.className='stat-grow';
      growEl.textContent=d.summary.filteredBookingsCount+' paid booking'+(d.summary.filteredBookingsCount===1?'':'s');
    } else {
      const g=isWeekly?d.summary.weeklyRevenueGrowthPct:d.summary.revenueGrowthPct;
      growEl.className='stat-grow '+(g>=0?'up':'down');
      growEl.textContent=(g>=0?'▲ ':'▼ ')+Math.abs(g)+'% vs last '+(isWeekly?'week':'month');
    }
  }

  renderBarChart(document.getElementById('an-monthly-chart'),
    series.map(m=>({label:m.label,value:m.revenue,sub:m.bookings+' paid booking'+(m.bookings===1?'':'s')})),
    {fmtAxis:v=>fmtCompact(v), fmtValue:fmtRp, highlightLast:true});
}
function populateAnRevYearFilter(){
  const sel=document.getElementById('an-rev-f-year'); if(!sel) return;
  const current=sel.value;
  const curY=new Date().getFullYear();
  const years=[]; for(let y=curY;y>=curY-5;y--) years.push(y);
  sel.innerHTML='<option value="">All Years</option>'+years.map(y=>`<option value="${y}">${y}</option>`).join('');
  if(years.includes(Number(current))) sel.value=current;
}
function onAnRevDateFilterChange(){
  // An exact date is the most specific filter, so picking one clears the
  // broader month/year dropdowns rather than trying to combine with them
  // (same rule as the Bookings tab's date filter).
  if(gv('an-rev-f-date')){ sv('an-rev-f-month',''); sv('an-rev-f-year',''); }
  applyRevenueFilter();
}
function applyRevenueFilter(){
  const date=gv('an-rev-f-date');
  if(date){ sv('an-rev-f-month',''); sv('an-rev-f-year',''); }
  const month=gv('an-rev-f-month');
  const year=gv('an-rev-f-year');
  loadAnalytics({date,month,year});
}
function clearRevenueFilter(){
  sv('an-rev-f-date',''); sv('an-rev-f-month',''); sv('an-rev-f-year','');
  loadAnalytics();
}
async function loadAnalytics(filter){
  if(!isAdminRole()) return;
  try{
    populateAnRevYearFilter();
    let url='/api/stats/admin';
    if(filter && (filter.date||filter.month||filter.year)){
      const qs=new URLSearchParams();
      if(filter.date){ qs.set('from',filter.date); qs.set('to',filter.date); }
      if(filter.year) qs.set('year',filter.year);
      if(filter.month) qs.set('month',filter.month);
      url+='?'+qs.toString();
    }
    const r=await fetch(url); const d=await r.json();
    if(d.error) return;
    _anLoaded=true;
    _anData=d;

    const usingFilter = d.summary.filteredRange!=null;
    st('an-rev', fmtRp(usingFilter ? d.summary.filteredRevenue : d.summary.totalRevenue));
    st('an-avg',fmtRp(d.summary.avgBookingValue));
    st('an-canc',d.summary.cancellationRate+'%');
    st('an-occ',d.summary.occupancyRate+'%');
    st('an-active-pkg',d.summary.activePackagesCount);

    // Revenue chart (Monthly/Weekly toggle)
    renderRevenueChart();

    // Top classes
    renderHBars(document.getElementById('an-top-classes'),
      d.topClasses.map(c=>({label:c.name,value:c.bookings})),
      {fmtValue:v=>v+'x', fmtAxis:v=>String(Math.round(v))});

    // Instructors (by revenue)
    renderHBars(document.getElementById('an-instructors'),
      d.instructorPerformance.map(i=>({label:i.name,value:i.revenue})),
      {fmtValue:fmtRp});

    // Bookings by day
    renderBarChart(document.getElementById('an-day-chart'),
      d.bookingsByDay.map(x=>({label:x.day.slice(0,3),value:x.count,sub:x.day})),
      {alt:true, fmtAxis:v=>String(Math.round(v)), fmtValue:v=>v+' booking'+(v===1?'':'s')});

    // Busiest hours
    renderBarChart(document.getElementById('an-hour-chart'),
      d.peakHours.map(h=>({label:h.hour,value:h.count})),
      {fmtAxis:v=>String(Math.round(v)), fmtValue:v=>v+' booking'+(v===1?'':'s')});

    // Member growth
    renderBarChart(document.getElementById('an-member-chart'),
      d.memberGrowth.map(m=>({label:m.label,value:m.count})),
      {alt:true, highlightLast:true, fmtAxis:v=>String(Math.round(v)), fmtValue:v=>v+' new member'+(v===1?'':'s')});

    // Membership distribution
    renderHBars(document.getElementById('an-membership-dist'),
      Object.entries(d.membershipDist).map(([type,count])=>({label:type,value:count,cap:true})),
      {fmtAxis:v=>String(Math.round(v))});
  }catch(e){ console.error('Analytics error:',e); }
}

/* ── REALTIME (polling — no Socket.IO, safe on any budget hosting) ── */
let _adminPollTimer=null;
function initAdminSocket(){
  if(_adminPollTimer) clearInterval(_adminPollTimer);
  _adminPollTimer=setInterval(pollAdminUpdates, 20000);
}
async function pollAdminUpdates(){
  const before=new Set(_anotifs.map(n=>n.id));
  await loadAdminNotifs();
  const hasNew=_anotifs.some(n=>!before.has(n.id));
  if(hasNew){
    const newest=_anotifs.find(n=>!before.has(n.id));
    if(newest) toast(newest.title+': '+newest.message, newest.type==='warning'?'err':'ok');
    loadABk().then(()=>updateStats());
    // Refresh admin lists that can change without a full page reload.
    if(newest?.title?.toLowerCase().includes('member')) loadAMb();
    if(newest?.title?.toLowerCase().includes('membership')) loadAMb();
    if(newest?.message?.toLowerCase().includes('joined')) loadAMb();
    if(newest?.title?.toLowerCase().includes('feedback')) loadAFb();
    if(_anLoaded) loadAnalytics();
  }
  if(document.getElementById('adm-schedule')?.classList.contains('active')) loadASch();
}

/* ── ADMIN NOTIFICATIONS ── */
let _anotifs=[];
async function loadAdminNotifs(){
  try{
    const r=await fetch('/api/notifications/admin'); _anotifs=await r.json();
    renderAdminNotifPanel();
  }catch(e){}
}
function renderAdminNotifPanel(){
  const list=document.getElementById('notif-list');
  const dot=document.getElementById('notif-dot');
  const unread=_anotifs.filter(n=>!n.read).length;
  if(dot) dot.classList.toggle('show',unread>0);
  if(!list) return;
  if(!_anotifs.length){ list.innerHTML='<div class="notif-empty">No notifications yet.</div>'; return; }
  list.innerHTML=_anotifs.map(n=>`
    <a href="${n.link||'#'}" class="notif-item ${n.read?'':'unread'}" onclick="markAdminNotifRead('${n.id}')">
      <div class="notif-item-top">${n.read?'':'<span class="notif-item-dot"></span>'}<span class="notif-item-title">${n.title}</span></div>
      <div class="notif-item-msg">${n.message}</div>
      <div class="notif-item-time">${timeAgo(n.created_at)}</div>
    </a>`).join('');
}
function toggleNotifPanel(){
  const p=document.getElementById('notif-panel'); if(!p) return;
  const willOpen=!p.classList.contains('open');
  document.querySelectorAll('.notif-panel.open').forEach(el=>el.classList.remove('open'));
  if(willOpen){ p.classList.add('open'); loadAdminNotifs(); }
}
document.addEventListener('click',e=>{
  if(!e.target.closest('.notif-wrap')) document.querySelectorAll('.notif-panel.open').forEach(el=>el.classList.remove('open'));
});
async function markAdminNotifRead(id){
  const n=_anotifs.find(x=>x.id===id); if(n) n.read=true;
  renderAdminNotifPanel();
  try{ await fetch('/api/notifications/'+id+'/read',{method:'PUT'}); }catch(e){}
}
async function markAllNotifsRead(event){
  if(event) event.stopPropagation();
  _anotifs.forEach(n=>n.read=true); renderAdminNotifPanel();
  try{ await fetch('/api/notifications/read-all',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({audience:'admin'})}); }catch(e){}
}
function timeAgo(iso){
  if(!iso) return '';
  const s=Math.floor((Date.now()-new Date(iso).getTime())/1000);
  if(s<60) return 'Just now';
  if(s<3600) return Math.floor(s/60)+' min ago';
  if(s<86400) return Math.floor(s/3600)+' hr ago';
  return Math.floor(s/86400)+' day(s) ago';
}

function sw(id,btn){
  document.querySelectorAll('.adm-panel').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.adm-link').forEach(b=>b.classList.remove('active'));
  document.getElementById('adm-'+id)?.classList.add('active');
  btn?.classList.add('active');
}

document.addEventListener('DOMContentLoaded', async ()=>{
  const manualMembershipButton = document.getElementById('btn-add-member-membership');
  if(manualMembershipButton){
    manualMembershipButton.addEventListener('click', () => { openManualPkgMo(); });
  }
  loadCurrentStaff();
  const token = localStorage.getItem('avaia_staff');

  if(!CURRENT_STAFF || !token){
    document.getElementById('gate').style.display='flex';
    return;
  }

  // Never trust stale localStorage alone. Validate the staff JWT before opening
  // the admin application.
  try{
    const r = await fetch('/api/me');
    if(r.ok){
      const d = await r.json();
      if(d?.user){
        CURRENT_STAFF = d.user;
        localStorage.setItem('avaia_staff_user', JSON.stringify(d.user));
        showAdm();
        return;
      }
    }
  }catch(e){}

  localStorage.removeItem('avaia_staff');
  localStorage.removeItem('avaia_staff_user');
  CURRENT_STAFF = null;
  document.getElementById('gate').style.display='flex';
});
