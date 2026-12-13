const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('class descriptions have one clean source and reach both customer surfaces', () => {
  const source = JSON.parse(read('data/class-descriptions.json'));
  const namesAndAliases = source.flatMap(item => [item.name, ...(Array.isArray(item.aliases) ? item.aliases : [])]);
  const normalizedNames = namesAndAliases.map(item => String(item).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase());
  assert.ok(source.length > 0);
  assert.equal(new Set(normalizedNames).size, namesAndAliases.length);
  for (const item of source) {
    assert.ok(item.name);
    assert.ok(item.type);
    assert.ok(item.instructor);
    assert.ok(item.level);
    assert.equal(typeof item.description, 'string');
    assert.ok(item.description.trim());
  }
  const server = read('server.js');
  const classesPage = read('public/pages/classes.html');
  const core = read('public/js/core.js');
  assert.match(server, /require\('\.\/data\/class-descriptions\.json'\)/);
  assert.match(server, /Array\.isArray\(item\.aliases\)/);
  assert.match(server, /description:classDescriptionFor\(s\.classes\?\.name/);
  assert.match(server, /description:classDescriptionFor\(c\.name/);
  assert.match(classesPage, /escHtml\(c\.description\)/);
  assert.match(core, /qs\('#bk-description'\)\.textContent=_BK\.description/);
});

test('class descriptions are editable, persisted, and safe on long checkout screens', () => {
  const server = read('server.js');
  const admin = read('public/js/admin.js');
  const adminHtml = read('public/pages/admin.html');
  const core = read('public/js/core.js');
  const migration = read('migrations/020_class_descriptions.sql');
  const globalCss = read('public/css/global.css');
  assert.match(migration, /add column if not exists description text not null default ''/i);
  assert.match(server, /function normalizeClassDescription\(value\)/);
  assert.match(server, /body\.description=normalizeClassDescription\(body\.description\)/);
  assert.match(server, /const savedDescription\s*=\s*String\(fallback \?\? ''\)\.trim\(\)/);
  assert.match(adminHtml, /id="cls-mo"[^>]*role="dialog"/);
  assert.match(adminHtml, /id="cls-desc"[^>]*maxlength="5000"/);
  assert.match(adminHtml, /id="cls-desc"[^>]*aria-describedby="cls-desc-hint"/);
  assert.match(admin, /sv\('cls-desc',c\.description\|\|''\)/);
  assert.match(admin, /description:gv\('cls-desc'\)/);
  assert.match(core, /id="bk-description"/);
  assert.match(core, /id="bk-form"/);
  assert.match(core, /id="bk-fn"/);
  assert.match(globalCss, /\.mo\{[^}]*overflow-y:auto;overscroll-behavior:contain/);
  assert.match(globalCss, /\.bk-box\{[^}]*overflow-y:auto/);
});

test('class editing identifies the customer copy and payment failures stay readable', () => {
  const adminHtml = read('public/pages/admin.html');
  const admin = read('public/js/admin.js');
  const core = read('public/js/core.js');
  const server = read('server.js');
  const paymentError = read('public/pages/payment-error.html');
  assert.match(adminHtml, /<th>Description<\/th>/);
  assert.match(adminHtml, /id="cls-edit-context"/);
  assert.match(adminHtml, /id="cls-desc-preview"/);
  assert.match(adminHtml, /oninput="syncClassDescriptionMeta\(\)"/);
  assert.match(admin, /function syncClassDescriptionMeta\(\)/);
  assert.match(admin, /function readableErrorMessage\(value/);
  assert.match(core, /function readableErrorMessage\(value/);
  assert.match(core, /readableErrorMessage\(txn\.error/);
  assert.match(server, /We could not start the payment\. Please try again\./);
  assert.match(server, /We could not check this booking payment right now/);
  assert.match(paymentError, /Payment Not Completed/);
  assert.match(paymentError, /do not pay again yet/);
  assert.doesNotMatch(server.slice(server.indexOf("app.post('/api/payment/create'"), server.indexOf("app.post('/api/payment/notification'")), /res\.status\(500\)\.json\(\{error:e\.message\}\)/);
});

test('all server and browser JavaScript assets parse', () => {
  for (const file of ['server.js', 'public/js/core.js', 'public/js/admin.js']) {
    assert.doesNotThrow(() => new vm.Script(read(file), { filename: file }));
  }
  for (const file of [
    'public/pages/home.html',
    'public/pages/schedule.html',
    'public/pages/booking.html',
    'public/pages/admin.html',
    'public/pages/payment-finish.html',
    'public/pages/payment-pending.html',
    'public/pages/payment-error.html',
  ]) {
    const scripts = [...read(file).matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
    for (const [index, match] of scripts.entries()) {
      assert.doesNotThrow(
        () => new vm.Script(match[1], { filename: `${file}#script${index + 1}` }),
      );
    }
  }
});

test('Book actions use one dedicated checkout page with description and one guest form', () => {
  const server = read('server.js');
  const home = read('public/pages/home.html');
  const schedule = read('public/pages/schedule.html');
  const booking = read('public/pages/booking.html');
  const core = read('public/js/core.js');
  assert.match(server, /app\.get\('\/booking',\s*\(req,res\)=>res\.sendFile\('booking\.html'/);
  assert.match(home, /window\.location\.href='\/booking\?schedule_id=/);
  assert.match(schedule, /window\.location\.href='\/booking\?schedule_id=/);
  assert.doesNotMatch(home, /onclick="[^\"]*openBooking\(/);
  assert.doesNotMatch(schedule, /onclick="[^\"]*openBooking\(/);
  assert.match(booking, /id="booking-checkout-page"/);
  assert.match(booking, /id="bk-description"/);
  assert.match(booking, /id="bk-form"[^>]*onsubmit=/);
  assert.match(booking, /id="bk-fn"/);
  assert.match(booking, /id="bk-email"/);
  assert.match(core, /window\.PAGE_ID==='booking'/);
  assert.match(core, /function completeBooking\(message\)/);
});

test('guest booking price is verified from the database, not the browser amount', () => {
  const server = read('server.js');
  assert.equal(server.includes("if(!bookingData||!amount)"), false);
  assert.match(server, /const bookingData=\{\s*name:String\(rawBookingData\.name/);
  assert.doesNotMatch(server, /const bookingData=\{\.\.\.rawBookingData\}/);
  assert.match(server, /select\('id,session_date,time,slots,classes\(name,price\)'\)/);
  assert.match(server, /bookingData\.class=verifiedClassName/);
  assert.match(server, /const verifiedPrice = parsePositiveInteger\(scheduleRow\.classes\?\.price\);/);
  assert.match(server, /amount = verifiedPrice;/);
  assert.ok(server.indexOf('amount = verifiedPrice;') < server.indexOf('transaction_details:{order_id:orderId,gross_amount:amount}'));
});

test('invalid booking prices never render as IDR 0 or submit', () => {
  const core = read('public/js/core.js');
  assert.equal(core.includes('price:price||0'), false);
  assert.match(core, /hasValidPrice\?'IDR '\+numericPrice\.toLocaleString\('en-US'\):'Unavailable'/);
  assert.match(core, /!_BK \|\| !Number\.isFinite\(_BK\.price\)/);
});

test('payment flows have finite failure paths', () => {
  const core = read('public/js/core.js');
  assert.match(core, /s\.onerror=/);
  assert.match(core, /Payment gateway timed out/);
  for (const file of ['public/pages/payment-finish.html', 'public/pages/payment-pending.html']) {
    assert.match(read(file), /controller\.abort\(\)/);
  }
});

test('credit edits are behind the member Edit action', () => {
  const admin = read('public/js/admin.js');
  const html = read('public/pages/admin.html');
  assert.equal(admin.includes('openEditMbPkg('), false);
  assert.equal(html.includes('id="empk-mo"'), false);
  assert.match(html, /id="emb-pkg-used"/);
  assert.match(admin, /fetch\('\/api\/member-packages\/'\+packageId/);
});

test('membership edits preserve lifecycle status unless explicitly changed', () => {
  const server = read('server.js');
  assert.match(server, /before\.status\)\?before\.status:'active'/);
  assert.match(server, /if\(String\(pkg\.status\|\|'active'\)!=='active'\)/);
});

test('manual membership retries have a database idempotency key', () => {
  const server = read('server.js');
  const migration = read('migrations/016_manual_membership_idempotency.sql');
  assert.match(server, /record\.manual_fingerprint=crypto\.createHash\('sha256'\)/);
  assert.match(server, /eq\('manual_fingerprint',record\.manual_fingerprint\)/);
  assert.match(migration, /create unique index if not exists member_packages_manual_fingerprint_uidx/);
});

test('membership packages cannot reintroduce zero-price purchases', () => {
  const server = read('server.js');
  const admin = read('public/js/admin.js');
  const pricing = read('public/pages/pricing.html');
  assert.match(server, /Package name, price, credits and validity must all be valid positive values/);
  assert.match(server, /const packagePrice=parsePositiveInteger\(pkg\.price\)/);
  assert.match(admin, /Package name, price, credits and validity must all be valid positive values/);
  assert.match(pricing, /const validPrice = Number\.isFinite\(Number\(p\.price\)\)/);
});

test('payment simulation and fake webhooks are disabled unless explicitly enabled for local demos', () => {
  const server = read('server.js');
  assert.match(server, /ALLOW_PAYMENT_SIMULATION/);
  assert.match(server, /Payment simulation is disabled/);
  assert.match(server, /Payment notifications are disabled/);
  assert.match(server, /JWT_SECRET must be set in production/);
  assert.match(server, /ALLOWED_ORIGIN must be restricted in production/);
});

test('public guest payment endpoints are rate-limited and do not expose server identity or PII', () => {
  const server = read('server.js');
  // End the slice at the next function declaration, not at comment text —
  // a comment-wording edit must never be able to change what this checks.
  const statusRouteStart = server.indexOf("app.get('/api/payment/status/:orderId'");
  const statusRoute = server.slice(
    statusRouteStart,
    server.indexOf('async function reconcileAllPendingPayments', statusRouteStart),
  );
  assert.match(server, /const paymentCreateLimiter = rateLimit\(/);
  assert.match(server, /app\.post\('\/api\/payment\/create',paymentCreateLimiter/);
  assert.match(server, /const paymentStatusLimiter = rateLimit\(/);
  assert.match(server, /app\.get\('\/api\/payment\/status\/:orderId',paymentStatusLimiter/);
  assert.match(server, /publicBookingPayment\(row\)/);
  assert.match(server, /publicPackagePayment\(row\)/);
  assert.match(server, /function escapeHtml\(value\)/);
  assert.doesNotMatch(server, /emailUser:USE_EMAIL\?EMAIL_USER/);
  assert.doesNotMatch(statusRoute, /select\('\*'\)/);
});

test('booking imports cannot create zero or null price non-package rows', () => {
  const server = read('server.js');
  assert.match(server, /parseMoneyInteger/);
  assert.match(server, /A positive Amount\/Price is required for non-package bookings/);
  assert.match(server, /skipped\.push/);
});

test('database integrity migration blocks duplicate checkouts and invalid money', () => {
  const migration = read('migrations/017_integrity_hardening.sql');
  assert.match(migration, /pending_bookings_identity_schedule_uidx/);
  assert.match(migration, /pending_package_request_fingerprint_uidx/);
  assert.match(migration, /bookings_identity_schedule_uidx/);
  assert.match(migration, /bookings_amount_integrity_chk/);
  assert.match(migration, /classes_name_normalized_uidx/);
  assert.match(migration, /not like 'cancelled%'/i);
  assert.doesNotMatch(migration, /not like 'cancelled_%'/i);
  assert.match(migration, /revoke execute on function public\.rls_auto_enable/i);
  assert.match(migration, /drop policy if exists "Bookings insert"/i);
});

test('password reset links last 60 minutes and expired vs invalid are distinct errors', () => {
  const server = read('server.js');
  const i18nEn = read('public/js/i18n.js');
  // The window itself, and every place that tells a human how long it is,
  // must agree — a mismatch here is exactly what made a real member's link
  // feel like it expired "too fast" even though the code and the stored
  // expires_at were internally consistent.
  assert.match(server, /Date\.now\(\) \+ 60\*60\*1000/);
  assert.doesNotMatch(server, /Date\.now\(\) \+ 30\*60\*1000/);
  assert.match(server, /expires in 60 minutes/);
  assert.doesNotMatch(server, /expires in 30 minutes/);
  assert.match(i18nEn, /expires in 60 minutes/);
  assert.doesNotMatch(i18nEn, /expires in 30 minutes/);
  // A token that plain doesn't exist (already used, or superseded by a
  // newer request) and a token that exists but is past its expires_at are
  // different situations with different fixes for the member to try next —
  // collapsing them into one "invalid or has expired" string hid which one
  // actually happened.
  assert.doesNotMatch(server, /This password reset link is invalid or has expired\./);
  assert.match(server, /This password reset link is invalid\. It may have already been used/);
  assert.match(server, /This password reset link has expired \(links are valid for 60 minutes\)\./);
});

test('admin Bookings and Members panels both have a working name search', () => {
  const html = read('public/pages/admin.html');
  const js = read('public/js/admin.js');
  assert.match(html, /id="bk-f-name"/);
  assert.match(html, /id="mb-f-name"/);
  // Both must actually re-render on every keystroke (oninput), not just on
  // blur/change — a search box that only filters after you click away from
  // it reads as broken.
  assert.match(html, /id="bk-f-name"[^>]*oninput="renderABkTable\(\)"/);
  assert.match(html, /id="mb-f-name"[^>]*oninput="renderAMbTable\(\)"/);
  // The match itself must be case-insensitive and substring, not exact —
  // an admin typing a first name should find "Ani Wijaya" and "Citra Ani"
  // alike, not need the full, exactly-cased name.
  assert.match(js, /fName=gv\('bk-f-name'\)\.trim\(\)\.toLowerCase\(\)/);
  assert.match(js, /String\(b\.name\|\|''\)\.toLowerCase\(\)\.includes\(fName\)/);
  assert.match(js, /fName=gv\('mb-f-name'\)\.trim\(\)\.toLowerCase\(\)/);
  assert.match(js, /String\(m\.name\|\|''\)\.toLowerCase\(\)\.includes\(fName\)/);
  // Clearing the booking filters must reset the name field too, or a
  // forgotten search term silently keeps hiding rows after "Clear" is
  // clicked.
  assert.match(js, /function clearBkFilters\(\)\{\s*sv\('bk-f-name',''\);/);
  // loadAMb must delegate to a separately-callable render function, or a
  // keystroke in the search box would have to needlessly re-fetch from the
  // server just to re-filter data already in memory.
  assert.match(js, /async function loadAMb\(\)\{[\s\S]*?renderAMbTable\(\);\s*\}/);
  assert.match(js, /function renderAMbTable\(\)\{/);
});

test('booking and membership purchase reject malformed email/phone before touching Midtrans', () => {
  const server = read('server.js');
  assert.match(server, /function isValidEmailFormat\(email\)\{/);
  assert.match(server, /function isValidPhoneFormat\(phone\)\{/);
  // Real production data this was found from: "name@gmail." (no TLD after
  // the final dot) and "name91yahoo.com" (missing "@" entirely) both slipped
  // through to Midtrans, which rejected the transaction with no clear reason
  // shown to the guest — who then just kept retrying the same typo.
  assert.doesNotMatch(isValidEmailFormatSrc(server), /^$/); // sanity: extraction below actually found something
  assert.match(server, /isValidEmailFormat\(bookingData\.email\)/);
  assert.match(server, /isValidPhoneFormat\(bookingData\.phone\)/);
  assert.match(server, /isValidPhoneFormat\(memberPhone\)/);
  // The two checks must run before reserveScheduleSlot / any pending row
  // insert — otherwise a rejected attempt still burns a slot reservation.
  const createHandlerStart = server.indexOf("app.post('/api/payment/create'");
  const emailCheckPos = server.indexOf('isValidEmailFormat(bookingData.email)', createHandlerStart);
  const reservePos = server.indexOf('reserveScheduleSlot(', createHandlerStart);
  assert.ok(createHandlerStart > -1 && emailCheckPos > -1 && reservePos > -1 && emailCheckPos < reservePos);
});

test('a pending payment Midtrans has no record of expires much sooner than one Midtrans confirms as pending', () => {
  const server = read('server.js');
  // Check the relationship, not an exact number — both thresholds are
  // reasonable to tune as a business decision (e.g. how long a bank-transfer
  // VA should realistically get), but "Midtrans has no record of this order
  // at all" must always time out sooner than "Midtrans confirms it's still
  // genuinely pending", or the whole point of splitting them is lost.
  const unknownMs = Number((server.match(/PENDING_PAYMENT_UNKNOWN_MAX_AGE_MS\s*=\s*([0-9*]+)/)||[])[1]?.split('*').reduce((a,b)=>a*Number(b),1));
  const confirmedMs = Number((server.match(/(?<!UNKNOWN_)PENDING_PAYMENT_MAX_AGE_MS\s*=\s*([0-9*]+)/)||[])[1]?.split('*').reduce((a,b)=>a*Number(b),1));
  assert.ok(Number.isFinite(unknownMs) && unknownMs>0, 'PENDING_PAYMENT_UNKNOWN_MAX_AGE_MS must be defined');
  assert.ok(Number.isFinite(confirmedMs) && confirmedMs>0, 'PENDING_PAYMENT_MAX_AGE_MS must be defined');
  assert.ok(unknownMs<confirmedMs, `unknown-to-Midtrans threshold (${unknownMs}ms) must be shorter than confirmed-still-pending (${confirmedMs}ms)`);
  // The old version bailed out on a null result (Midtrans status check
  // failed / order unknown to Midtrans) before the age check ever ran, so a
  // booking whose Midtrans transaction was never created — because the
  // guest closed the tab before the payment widget loaded — could never be
  // auto-expired at all, not even after weeks. It sat there forever,
  // permanently blocking that same person from re-booking the same class
  // session (the unique index on identity+schedule+not-cancelled).
  assert.doesNotMatch(server, /if\(!result \|\| result\.confirmed \|\| result\.cancelled \|\| !createdAt\) return result;/);
  assert.match(server, /if\(result\?\.confirmed \|\| result\?\.cancelled \|\| !createdAt\) return result;/);
  assert.match(server, /const threshold = result \? PENDING_PAYMENT_MAX_AGE_MS : PENDING_PAYMENT_UNKNOWN_MAX_AGE_MS;/);
});

function isValidEmailFormatSrc(server){
  const start = server.indexOf('function isValidEmailFormat(email){');
  return server.slice(start, start+120);
}

test('cancelling a booking never gets permanently stuck when its schedule row was since deleted', () => {
  const server = read('server.js');
  const fnStart = server.indexOf('async function cancelBooking(orderId,reason){');
  const fnBody = server.slice(fnStart, fnStart + server.slice(fnStart).indexOf('\nasync function '));
  // Before this fix, releaseScheduleSlot() returning false for ANY reason
  // (including "no such schedule row") made this function throw before ever
  // updating pending_bookings.status — so a booking whose schedule_id no
  // longer existed (schedules get recreated/cleaned up over time) could
  // never be cancelled, not even by the age-based expiry safety net, and
  // failed the exact same way on every 3-minute reconcile sweep forever.
  // Confirmed live: all 38 bookings stuck in "pending" (some over a month
  // old) pointed at a deleted schedule_id.
  assert.match(fnBody, /await supabase\.from\('schedule'\)\.select\('id'\)\.eq\('id',pending\.schedule_id\)\.maybeSingle\(\)/);
  assert.match(fnBody, /if\(!scheduleRow\)\{\s*released\s*=\s*true;/);
});

test('member self-cancel window is 8 hours everywhere it is stated, not 2', () => {
  const server = read('server.js');
  const dashboard = read('public/pages/dashboard.html');
  const policy = read('public/pages/cancel-policy.html');
  assert.match(server, /classTime\.getTime\(\)-8\*60\*60\*1000/);
  assert.match(server, /Cannot cancel less than 8 hours before class/);
  assert.match(server, /Cancellations must be made at least 8 hours before class/);
  assert.match(dashboard, /cannot be cancelled less than 8 hours before the class/);
  assert.match(policy, /at least <strong>8 hours before<\/strong>/);
  assert.match(policy, /Cancelling more than 8 hours before class/);
  // The "less than 8 hours: non-refundable" line only made sense next to a
  // 2-hour hard cutoff. With the cutoff itself at 8 hours there is no
  // in-between window left, so the line must be gone, not renumbered.
  assert.doesNotMatch(policy, /non-refundable/);
  assert.doesNotMatch(server + dashboard + policy, /2 hours? before/);
  // pricing.faq3 is the separate "how late can I book" rule, not cancellation.
  assert.match(read('public/js/i18n.js'), /close(?:s)? 2 hours before the class starts/);
});
