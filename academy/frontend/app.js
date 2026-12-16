const $ = s => document.querySelector(s);
async function api(path, body) { const r = await fetch(API + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (localStorage.token || '') }, body: body && JSON.stringify(body) }); const d = await r.json().catch(() => ({ error: 'Server error' })); if (!r.ok) throw Error([].concat(d.error).join(', ')); return d }
const say = e => $('#msg').textContent = e.message;
const el = (tag, text, parent) => { const n = document.createElement(tag); n.textContent = text; parent.append(n); return n };
async function signup() {
    try { const c = await api('/api/catalog'); c.programs.forEach(p => $('#pg').add(new Option(p.name, p.id, false, p.slug === location.hash.slice(1)))); c.cohorts.forEach(x => $('#co').add(new Option(x.name, x.id))) } catch (e) { say(e) }
    $('#f').onsubmit = async e => {
        e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); if (d.password !== d.confirm) return say(Error('Passwords do not match')); d.hasLaptop = d.acceptedTerms = true; if (!d.institution) delete d.institution;
        try { const r = await api('/api/signup', d); localStorage.token = r.token; location = r.paymentUrl } catch (x) { say(x) }
    }
}
function login() { $('#f').onsubmit = async e => { e.preventDefault(); try { const r = await api('/api/login', Object.fromEntries(new FormData(e.target))); localStorage.token = r.token; if (r.role !== 'STUDENT') return say(Error('Admin screens are not built yet')); location = 'dashboard.html' } catch (x) { say(x) } } }
async function dashboard() {
    try {
        for (const e of await api('/api/me')) {
            const box = el('section', '', $('#dash')); box.className = 'card'; el('h2', e.program.name, box); const n = e.unlockedMonths.length; el('p', e.cohort.name + ': ' + n + ' of 3 months unlocked', box); el('progress', '', box).value = n / 3;
            if (n < 3) el('button', e.plan === 'FULL' ? 'Pay tuition' : 'Pay month ' + (n + 1), box).onclick = async () => { try { location = (await api('/api/enrollments/' + e.id + '/pay', {})).paymentUrl } catch (x) { say(x) } };
            const c = await api('/api/enrollments/' + e.id + '/curriculum');
            for (const l of c.lessons) { const d = el('details', '', box); el('summary', (l.locked ? 'Locked: ' : '') + 'Week ' + l.week + ': ' + l.title, d); el('p', l.locked ? 'Pay for this month to unlock.' : l.content, d); for (const u of [l.videoUrl, l.fileUrl]) if (u?.startsWith('https://')) el('a', 'Open resource ', d).href = u }
            for (const a of c.assessments) {
                const d = el('details', '', box); el('summary', (a.locked ? 'Locked: ' : '') + a.title, d); if (a.locked) continue; el('p', a.brief, d); const s = a.submissions[0]; if (s) { el('p', 'Status: ' + s.status + (s.score != null ? ', score ' + s.score : ''), d); s.comments.forEach(m => el('p', '' + m.body, d)) }
                const i = el('input', '', d); i.type = 'url'; i.placeholder = 'https:// link to your work'; el('button', 'Submit', d).onclick = async () => { try { await api('/api/assessments/' + a.id + '/submit', { url: i.value }); location.reload() } catch (x) { say(x) } }
            }
        }
    }
    catch (x) { say(x); if (/log in/i.test(x.message)) location = 'login.html' }
}