import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { PrismaClient } from '@prisma/client';

const { JWT_SECRET, PAYSTACK_SECRET_KEY, FRONTEND_URL } = process.env;
if (!JWT_SECRET || !PAYSTACK_SECRET_KEY || !FRONTEND_URL) throw new Error('Missing environment variables');
const db = new PrismaClient();
const app = express();
app.set('trust proxy', 1);
app.use(cors({ origin: FRONTEND_URL }));

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const monthOf = week => Math.ceil(week / 4);

// Paystack webhook: needs the raw body, so it comes before express.json()
app.post('/api/paystack/webhook', express.raw({ type: '*/*' }), async (req, res) => {
  const hash = crypto.createHmac('sha512', PAYSTACK_SECRET_KEY).update(req.body).digest('hex');
  if (hash !== req.get('x-paystack-signature')) return res.sendStatus(401);
  const { event, data } = JSON.parse(req.body);
  if (event === 'charge.success') await confirmPayment(data.reference);
  res.sendStatus(200);
});
app.use(express.json({ limit: '100kb' }));

async function sendMail(to, subject, textContent, replyTo) {
  if (!process.env.BREVO_API_KEY) throw new Error('BREVO_API_KEY is not set');
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sender: { name: 'Prismforge Tech Academy', email: process.env.SENDER_EMAIL }, to: [{ email: to }], subject, textContent, replyTo: replyTo && { email: replyTo } })
  });
  if (!r.ok) throw new Error(`Email failed: ${r.status} ${await r.text()}`);
}

// The only way a month is unlocked: Paystack itself confirms the transaction
async function confirmPayment(reference) {
  const p = await db.payment.findUnique({ where: { reference }, include: { enrollment: { include: { user: true, program: true } } } });
  if (!p || p.status !== 'PENDING') return p?.status;
  const r = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, { headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` } });
  const { data } = await r.json();
  if (data?.status !== 'success' || data.currency !== 'NGN' || data.amount < p.amount) return 'PENDING';
  const first = await db.$transaction(async tx => {
    const { count } = await tx.payment.updateMany({ where: { id: p.id, status: 'PENDING' }, data: { status: 'SUCCESS', paidAt: new Date() } });
    if (!count) return false;
    const e = await tx.enrollment.findUnique({ where: { id: p.enrollmentId } });
    const months = e.plan === 'FULL' ? [1, 2, 3] : [...new Set([...e.unlockedMonths, p.installmentNumber])];
    await tx.enrollment.update({ where: { id: e.id }, data: { unlockedMonths: months } });
    return true;
  });
  if (first) {
    const { user, program } = p.enrollment;
    await sendMail(user.email, 'Payment receipt: Prismforge Tech Academy',
      `Hello ${user.name},\n\nWe have received your payment.\n\nProgram: ${program.name}\nAmount: NGN ${(p.amount / 100).toLocaleString()}\nReference: ${reference}\nDate: ${new Date().toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })}\n\nThank you.`
    ).catch(err => console.error(err.message));
  }
  return 'SUCCESS';
}

async function checkout(enrollment, email) {
  const full = enrollment.plan === 'FULL';
  const next = full ? 1 : [1, 2, 3].find(m => !enrollment.unlockedMonths.includes(m));
  if (!next || (full && enrollment.unlockedMonths.length === 3)) fail(400, 'Nothing left to pay');
  const program = await db.program.findUnique({ where: { id: enrollment.programId } });
  const amount = full ? program.fullPrice : program.installment;
  const reference = `PF-${crypto.randomUUID()}`;
  await db.payment.create({ data: { reference, amount, installmentNumber: next, enrollmentId: enrollment.id } });
  const r = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, amount, reference, callback_url: `${FRONTEND_URL}/dashboard.html` })
  });
  const body = await r.json();
  if (!body.status) fail(502, 'Payment could not start. Log in and try again.');
  return body.data.authorization_url;
}

const token = u => jwt.sign({ id: u.id }, JWT_SECRET, { expiresIn: '7d' });
const auth = (...roles) => async (req, res, next) => {
  let id;
  try { id = jwt.verify(req.get('authorization')?.slice(7), JWT_SECRET).id; } catch { fail(401, 'Please log in'); }
  req.user = await db.user.findUnique({ where: { id } });
  if (!req.user?.active) fail(401, 'Account unavailable');
  if (roles.length && !roles.includes(req.user.role)) fail(403, 'Not allowed');
  next();
};
const limit = rateLimit({ windowMs: 15 * 60_000, limit: 20 });

const Signup = z.object({
  name: z.string().min(2), email: z.string().email().toLowerCase(), password: z.string().min(8),
  phone: z.string().min(7), location: z.string().min(2), gender: z.string(), dob: z.string().date(),
  status: z.string(), institution: z.string().optional(), experience: z.string(),
  hasLaptop: z.literal(true), acceptedTerms: z.literal(true),
  programId: z.string(), cohortId: z.string(), plan: z.enum(['FULL', 'INSTALLMENT'])
});
app.post('/api/signup', limit, async (req, res) => {
  const { name, email, password, programId, cohortId, plan, ...profile } = Signup.parse(req.body);
  const program = await db.program.findFirst({ where: { id: programId, visible: true } });
  const cohort = await db.cohort.findUnique({ where: { id: cohortId } });
  if (!program || !cohort) fail(400, 'Unknown program or cohort');
  const taken = await db.enrollment.count({ where: { cohortId, unlockedMonths: { isEmpty: false } } });
  if (taken >= cohort.seats) fail(409, 'This cohort is full');
  const user = await db.user.create({ data: { name, email, profile, password: await bcrypt.hash(password, 12),
    enrollments: { create: { programId, cohortId, plan } } }, include: { enrollments: true } });
  res.status(201).json({ token: token(user), paymentUrl: await checkout(user.enrollments[0], email) });
});
app.post('/api/login', limit, async (req, res) => {
  const { email, password } = z.object({ email: z.string().toLowerCase(), password: z.string() }).parse(req.body);
  const u = await db.user.findUnique({ where: { email } });
  if (!u?.active || !(await bcrypt.compare(password, u.password))) fail(401, 'Wrong email or password');
  res.json({ token: token(u), role: u.role });
});
app.get('/api/catalog', async (req, res) => res.json({
  programs: await db.program.findMany({ where: { visible: true } }), cohorts: await db.cohort.findMany()
}));

const mine = async req => (await db.enrollment.findFirst({ where: { id: req.params.id, userId: req.user.id } })) ?? fail(404, 'Enrollment not found');
app.get('/api/me', auth(), async (req, res) => res.json(await db.enrollment.findMany({ where: { userId: req.user.id }, include: { program: true, cohort: true, payments: true } })));
app.post('/api/enrollments/:id/pay', auth(), async (req, res) => res.json({ paymentUrl: await checkout(await mine(req), req.user.email) }));
app.get('/api/enrollments/:id/curriculum', auth(), async (req, res) => {
  const e = await mine(req);
  const open = x => e.unlockedMonths.includes(monthOf(x.week));
  const lessons = await db.lesson.findMany({ where: { programId: e.programId, published: true }, orderBy: { week: 'asc' } });
  const assessments = await db.assessment.findMany({ where: { programId: e.programId }, orderBy: { week: 'asc' },
    include: { submissions: { where: { userId: req.user.id }, include: { comments: true } } } });
  const gate = x => open(x) ? x : { id: x.id, week: x.week, title: x.title, locked: true };
  res.json({ lessons: lessons.map(gate), assessments: assessments.map(gate) });
});
app.post('/api/assessments/:id/submit', auth('STUDENT'), async (req, res) => {
  const { url } = z.object({ url: z.string().url().startsWith('https://') }).parse(req.body);
  const a = await db.assessment.findUnique({ where: { id: req.params.id } });
  if (!a) fail(404, 'Assessment not found');
  const paid = await db.enrollment.findFirst({ where: { userId: req.user.id, programId: a.programId, unlockedMonths: { has: monthOf(a.week) } } });
  if (!paid) fail(403, 'Pay for this month to unlock it');
  const key = { userId: req.user.id, assessmentId: a.id };
  res.json(await db.submission.upsert({ where: { userId_assessmentId: key }, create: { ...key, url }, update: { url, status: 'PENDING', score: null } }));
});
app.post('/api/submissions/:id/comments', auth(), async (req, res) => {
  const { body } = z.object({ body: z.string().min(1) }).parse(req.body);
  const s = await db.submission.findUnique({ where: { id: req.params.id } });
  if (!s || (req.user.role === 'STUDENT' && s.userId !== req.user.id)) fail(404, 'Submission not found');
  res.json(await db.comment.create({ data: { body, submissionId: s.id, authorId: req.user.id } }));
});

const staff = auth('ADMIN', 'INSTRUCTOR'), admin = auth('ADMIN');
const Lesson = z.object({ programId: z.string(), week: z.number().int().min(1).max(12), title: z.string(), content: z.string(),
  videoUrl: z.string().url().optional(), fileUrl: z.string().url().optional(), published: z.boolean().optional() });
app.post('/api/admin/lessons', staff, async (req, res) => res.json(await db.lesson.create({ data: Lesson.parse(req.body) })));
app.patch('/api/admin/lessons/:id', staff, async (req, res) => res.json(await db.lesson.update({ where: { id: req.params.id }, data: Lesson.partial().parse(req.body) })));
app.delete('/api/admin/lessons/:id', staff, async (req, res) => res.json(await db.lesson.delete({ where: { id: req.params.id } })));
app.post('/api/admin/assessments', staff, async (req, res) => res.json(await db.assessment.create({ data:
  Lesson.pick({ programId: true, week: true, title: true }).extend({ brief: z.string(), deadline: z.string().datetime().optional() }).parse(req.body) })));
app.get('/api/admin/submissions', staff, async (req, res) => res.json(await db.submission.findMany({
  where: req.query.status ? { status: String(req.query.status) } : {},
  include: { assessment: true, comments: true, user: { select: { name: true, email: true } } } })));
app.post('/api/admin/submissions/:id/review', staff, async (req, res) => {
  const r = z.object({ status: z.enum(['APPROVED', 'NEEDS_REVISION']), score: z.number().int().min(0).max(100).optional(), comment: z.string().optional() })
    .refine(x => x.status === 'APPROVED' || x.comment?.trim(), 'A comment is required').parse(req.body);
  res.json(await db.submission.update({ where: { id: req.params.id }, data: { status: r.status, score: r.score,
    comments: r.comment ? { create: { body: r.comment, authorId: req.user.id } } : undefined } }));
});
app.get('/api/admin/students', admin, async (req, res) => res.json(await db.user.findMany({ where: { role: 'STUDENT' },
  select: { id: true, name: true, email: true, active: true, profile: true, enrollments: { include: { payments: true } } } })));
app.patch('/api/admin/students/:id', admin, async (req, res) => res.json(await db.user.update({ where: { id: req.params.id },
  data: z.object({ active: z.boolean() }).parse(req.body), select: { id: true, active: true } })));
app.patch('/api/admin/enrollments/:id/access', admin, async (req, res) => {
  const { unlockedMonths } = z.object({ unlockedMonths: z.array(z.number().int()) }).parse(req.body);
  const e = await db.enrollment.findUnique({ where: { id: req.params.id } });
  if (!e) fail(404, 'Not found');
  res.json(await db.enrollment.update({ where: { id: e.id }, data: { unlockedMonths: e.unlockedMonths.filter(m => unlockedMonths.includes(m)) } }));
});
app.patch('/api/admin/programs/:id', admin, async (req, res) => res.json(await db.program.update({ where: { id: req.params.id },
  data: z.object({ name: z.string(), fullPrice: z.number().int().positive(), installment: z.number().int().positive(), visible: z.boolean() }).partial().parse(req.body) })));

app.post('/api/assistant', rateLimit({ windowMs: 60_000, limit: 8 }), async (req, res) => {
  const { question } = z.object({ question: z.string().min(2).max(500) }).parse(req.body);
  if (!process.env.GEMINI_API_KEY) fail(503, 'Assistant not configured');
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.AI_MODEL || 'gemini-3.5-flash-lite'}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: 'You guide beginners at Prismforge Tech Academy. Tracks: Frontend, Backend, Data Analysis, Cybersecurity, AI Automation, DevOps; 12 weeks each. Give short, plain, numbered next steps. Stay on tech learning. Do not invent fees, dates or policies; refer those to prismforge1@gmail.com. Never help attack systems.' }] },
      contents: [{ role: 'user', parts: [{ text: question }] }]
    })
  });
  const data = await r.json();
  const answer = data.candidates?.[0]?.content?.parts?.map(p => p.text).join('');
  if (!r.ok || !answer) fail(502, 'Assistant unavailable');
  res.json({ answer });
});

app.get('/api/admin/overview', admin, async (req, res) => {
  const [programs, cohorts, lessons, assessments, students, submissions] = await Promise.all([
    db.program.findMany(), db.cohort.findMany(),
    db.lesson.findMany({ orderBy: { week: 'asc' } }), db.assessment.findMany({ orderBy: { week: 'asc' } }),
    db.user.findMany({ where: { role: 'STUDENT' }, select: { id: true, name: true, email: true, active: true, profile: true,
      enrollments: { include: { program: true, cohort: true, payments: true } } } }),
    db.submission.findMany({ include: { assessment: true, comments: true, user: { select: { name: true, email: true } } } })
  ]);
  res.json({ programs, cohorts, lessons, assessments, students, submissions });
});
const slugify = t => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
app.post('/api/admin/programs', admin, async (req, res) => {
  const d = z.object({ name: z.string().min(3), slug: z.string().optional(), fullPrice: z.number().int().positive(), installment: z.number().int().positive() }).parse(req.body);
  const slug = slugify(d.slug || d.name);
  if (slug.length < 2) fail(400, 'Please use letters or numbers in the program name');
  res.json(await db.program.create({ data: { slug, name: d.name, fullPrice: d.fullPrice, installment: d.installment } }));
});
const Cohort = z.object({ name: z.string().min(2), startDate: z.coerce.date(), seats: z.coerce.number().int().positive() });
app.post('/api/admin/cohorts', admin, async (req, res) => res.json(await db.cohort.create({ data: Cohort.parse(req.body) })));
app.patch('/api/admin/cohorts/:id', admin, async (req, res) => res.json(await db.cohort.update({ where: { id: req.params.id }, data: Cohort.partial().parse(req.body) })));
app.delete('/api/admin/assessments/:id', staff, async (req, res) => {
  if (await db.submission.count({ where: { assessmentId: req.params.id } })) fail(409, 'Students have already submitted work for this');
  res.json(await db.assessment.delete({ where: { id: req.params.id } }));
});
app.post('/api/payments/verify', auth(), async (req, res) => {
  const { reference } = z.object({ reference: z.string() }).parse(req.body);
  if (!await db.payment.findFirst({ where: { reference, enrollment: { userId: req.user.id } } })) fail(404, 'Payment not found');
  res.json({ status: await confirmPayment(reference) });
});
app.post('/api/contact', rateLimit({ windowMs: 15 * 60_000, limit: 5 }), async (req, res) => {
  const m = z.object({ name: z.string().min(2).max(100), email: z.string().email(), message: z.string().min(2).max(3000) }).parse(req.body);
  await sendMail(process.env.SENDER_EMAIL, `Website message from ${m.name}`, `${m.message}\n\nFrom: ${m.name} <${m.email}>`, m.email);
  res.json({ ok: true });
});

app.use((err, req, res, next) => {
  if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues.map(i => `${i.path.join('.')} ${i.message}`.trim()) });
  if (err.code === 'P2002') return res.status(409).json({ error: 'That record already exists' });
  if (err.code === 'P2025') return res.status(404).json({ error: 'Not found' });
  if (!err.status) console.error(err);
  res.status(err.status ?? 500).json({ error: err.status ? err.message : 'Something went wrong' });
});
const CORE = [['frontend', 'Frontend Web Development'], ['backend', 'Backend Web Development'], ['data', 'Data Analysis'], ['cyber', 'Cybersecurity'], ['ai', 'AI Automation & Engineering'], ['devops', 'DevOps Engineering']];
try {
  for (const [slug, name] of CORE) await db.program.upsert({ where: { slug }, update: {}, create: { slug, name, fullPrice: 13500000, installment: 5000000 } });
  console.log('Programs ready:', (await db.program.findMany()).map(p => `${p.slug}${p.visible ? '' : ' (hidden)'}`).join(', '));
} catch (e) { console.error('Could not check programs:', e.message); }
app.listen(process.env.PORT || 4000);
