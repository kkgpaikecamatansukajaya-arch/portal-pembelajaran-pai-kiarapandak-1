(() => {
'use strict';
const sb = window.supabase.createClient(window.PORTAL_CONFIG.url, window.PORTAL_CONFIG.key);
const DOMAIN = '@portal-pai.local';
const state = { me: null, tab: 'materi', classes: [], students: [], classId: null, studentId: null };
const root = document.getElementById('app');

/* ---------- util DOM (selalu textContent, aman dari XSS) ---------- */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter(x => x != null && x !== false));
  return el;
}
const btn = (label, onclick, variant = '') => h('button', { type: 'button', class: 'btn ' + (variant && 'btn--' + variant), onclick: e => guard(e.currentTarget, onclick) }, label);
const field = (label, control) => h('label', { class: 'field' }, label, control);
const input = (name, props = {}) => h('input', { name, ...props });
const area = (name, props = {}) => h('textarea', { name, ...props });
const select = (name, options, value, props = {}) => {
  const s = h('select', { name, ...props }, options.map(([v, l]) => h('option', { value: v }, l)));
  if (value != null) s.value = String(value);
  return s;
};
const badge = (text, v = '') => h('span', { class: 'badge ' + (v && 'badge--' + v) }, text);
const card = (...kids) => h('article', { class: 'card' }, kids);
const empty = text => h('p', { class: 'empty' }, text);
const tanggal = d => new Date(d).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });

let toastTimer;
function toast(msg, error) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'toast' + (error ? ' toast--galat' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
}
async function guard(el, fn) {
  if (el) el.disabled = true;
  try { await fn(); }
  catch (e) { console.error(e); toast(e.message || 'Terjadi kesalahan', true); }
  finally { if (el) el.disabled = false; }
}
function form(onsubmit, submitLabel, ...kids) {
  const button = h('button', { type: 'submit', class: 'btn' }, submitLabel);
  return h('form', { class: 'stack', onsubmit: e => {
    e.preventDefault();
    const f = e.currentTarget;
    guard(button, () => onsubmit(Object.fromEntries(new FormData(f)), f));
  } }, kids, h('div', {}, button));
}
const must = async q => { const { data, error } = await q; if (error) throw error; return data; };
const confirmDelete = (table, match, text) => btn('Hapus', async () => {
  if (!confirm(text)) return;
  await must(sb.from(table).delete().match(match)); await render();
}, 'bahaya');

const isStaff = () => ['admin', 'guru'].includes(state.me.role);
const className = id => state.classes.find(c => c.id === id)?.name ?? '-';

/* ---------- berkas ---------- */
async function upload(bucket, folder, file) {
  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
  const path = `${folder}/${crypto.randomUUID()}.${ext}`;
  await must(sb.storage.from(bucket).upload(path, file));
  return path;
}
const fileButton = (bucket, path) => btn('Buka lampiran', async () => {
  const w = window.open('', '_blank');
  const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, 300);
  if (error) { w?.close(); throw error; }
  if (w) { w.opener = null; w.location = data.signedUrl; } else location.href = data.signedUrl;
}, 'sekunder');
const fileInput = () => input('file', { type: 'file', accept: '.pdf,.jpg,.jpeg,.png' });

/* ---------- masuk ---------- */
function loginView(message) {
  root.replaceChildren(h('main', { class: 'login' }, card(
    h('h1', {}, 'Portal Belajar PAI'),
    h('p', { class: 'muted' }, message || 'Masuk dengan akun dari admin sekolah.'),
    form(async v => {
      const u = v.username.trim().toLowerCase();
      const { error } = await sb.auth.signInWithPassword({ email: u.includes('@') ? u : u + DOMAIN, password: v.password });
      if (error) throw new Error('Nama pengguna atau kata sandi salah.');
      await start();
    }, 'Masuk',
      field('Nama pengguna', input('username', { required: true, autocomplete: 'username' })),
      field('Kata sandi', input('password', { type: 'password', required: true, autocomplete: 'current-password' }))),
  )));
}

async function start() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return loginView();
  const me = await must(sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle());
  if (!me || !me.active) { await sb.auth.signOut(); return loginView('Akun ini belum aktif. Hubungi admin sekolah.'); }
  state.me = me;
  state.tab = 'materi';
  state.classes = await must(sb.from('classes').select('*').order('grade'));
  if (me.role === 'ortu') {
    const links = await must(sb.from('parent_students').select('student_id').eq('parent_id', me.id));
    state.students = links.length ? await must(sb.from('profiles').select('*').in('id', links.map(l => l.student_id)).order('full_name')) : [];
    state.studentId = state.students[0]?.id ?? null;
    state.classId = state.students[0]?.class_id ?? null;
  } else if (me.role === 'siswa') {
    state.studentId = me.id; state.classId = me.class_id;
  } else {
    state.classId = state.classes[0]?.id; state.studentId = null;
  }
  await render();
}

/* ---------- kerangka ---------- */
let renderId = 0;
async function render() {
  const id = ++renderId;
  const me = state.me;
  const tabs = [['materi', 'Materi'], ['kuis', 'Kuis'], ['tugas', 'Tugas'], ['hafalan', 'Hafalan']];
  if (me.role === 'admin') tabs.push(['akun', 'Akun']);
  const roleName = { admin: 'Admin sekolah', guru: 'Guru PAI', siswa: 'Siswa', ortu: 'Orang tua' }[me.role];

  let picker = null;
  if (isStaff() && state.tab !== 'akun') {
    picker = field('Kelas', select('kelas', state.classes.map(c => [c.id, c.name]), state.classId, { onchange: e => { state.classId = Number(e.target.value); state.studentId = null; guard(null, render); } }));
  } else if (me.role === 'ortu' && state.students.length) {
    picker = field('Anak', select('anak', state.students.map(s => [s.id, `${s.full_name} (${className(s.class_id)})`]), state.studentId, { onchange: e => {
      const s = state.students.find(x => x.id === e.target.value); state.studentId = s.id; state.classId = s.class_id; guard(null, render);
    } }));
  }

  const main = h('main', { class: 'main' }, picker, empty('Memuat…'));
  root.replaceChildren(
    h('header', { class: 'header' },
      h('div', {}, h('strong', {}, 'Portal Belajar PAI'), h('small', {}, `${me.full_name} · ${roleName}`)),
      btn('Keluar', async () => { await sb.auth.signOut(); state.me = null; loginView(); })),
    h('nav', { class: 'nav', 'aria-label': 'Menu utama' }, tabs.map(([k, label]) =>
      h('button', { type: 'button', class: 'btn btn--tab', 'aria-current': state.tab === k ? 'page' : null, onclick: () => { state.tab = k; guard(null, render); } }, label))),
    main);

  let content;
  if (state.tab !== 'akun' && !state.classId) content = [empty(me.role === 'ortu' ? 'Belum ada anak yang ditautkan. Hubungi admin sekolah.' : 'Kelas belum diatur. Hubungi admin sekolah.')];
  else content = await views[state.tab]();
  if (id !== renderId) return; // pengguna sudah pindah halaman
  main.lastChild.remove();
  main.append(...content.flat(Infinity).filter(Boolean));
}

/* ---------- materi ---------- */
async function materiView() {
  const list = await must(sb.from('materials').select('*').eq('class_id', state.classId).order('created_at', { ascending: false }));
  const adder = isStaff() && card(h('details', {}, h('summary', {}, '+ Tambah materi'), form(async (v, f) => {
    const file = f.file.files[0];
    const file_path = file ? await upload('materi', String(state.classId), file) : null;
    await must(sb.from('materials').insert({ class_id: state.classId, title: v.title, body: v.body, video_url: v.video_url || null, file_path, published: !v.draft }));
    toast('Materi disimpan'); await render();
  }, 'Simpan materi',
    field('Judul', input('title', { required: true })),
    field('Isi materi', area('body')),
    field('Tautan video (https://…)', input('video_url', { type: 'url', pattern: 'https://.*' })),
    field('Lampiran PDF/gambar (maks. 10 MB)', fileInput()),
    h('label', { class: 'row' }, input('draft', { type: 'checkbox' }), 'Simpan sebagai draf'))));

  return [h('h1', {}, 'Materi ' + className(state.classId)), adder,
    list.length ? list.map(m => card(
      h('div', { class: 'row between' }, h('h2', {}, m.title), !m.published && badge('Draf', 'ingat')),
      m.body && h('p', { class: 'pre' }, m.body),
      h('div', { class: 'row' },
        m.video_url && h('a', { href: m.video_url, target: '_blank', rel: 'noopener noreferrer' }, 'Tonton video'),
        m.file_path && fileButton('materi', m.file_path),
        isStaff() && btn(m.published ? 'Jadikan draf' : 'Terbitkan', async () => { await must(sb.from('materials').update({ published: !m.published }).eq('id', m.id)); await render(); }, 'sekunder'),
        isStaff() && confirmDelete('materials', { id: m.id }, `Hapus materi "${m.title}"?`))
    )) : empty('Belum ada materi untuk kelas ini.')];
}

/* ---------- kuis ---------- */
async function kuisView() {
  const quizzes = await must(sb.from('quizzes').select('*').eq('class_id', state.classId).order('created_at', { ascending: false }));
  const ids = quizzes.map(q => q.id);
  const questions = ids.length ? await must(sb.from('questions').select('*').in('quiz_id', ids).order('position').order('id')) : [];
  let aq = ids.length ? sb.from('quiz_attempts').select('*').in('quiz_id', ids) : null;
  if (aq && !isStaff()) aq = aq.eq('student_id', state.studentId);
  const attempts = aq ? await must(aq) : [];
  const keys = isStaff() && questions.length ? await must(sb.from('question_keys').select('*').in('question_id', questions.map(q => q.id))) : [];
  const names = isStaff() ? await must(sb.from('profiles').select('id, full_name').eq('role', 'siswa')) : [];

  const adder = isStaff() && card(h('details', {}, h('summary', {}, '+ Buat kuis'), form(async v => {
    await must(sb.from('quizzes').insert({ class_id: state.classId, title: v.title }));
    toast('Kuis dibuat sebagai draf. Tambahkan soal lalu terbitkan.'); await render();
  }, 'Buat kuis', field('Judul kuis', input('title', { required: true })))));

  const staffQuiz = q => {
    const qs = questions.filter(x => x.quiz_id === q.id);
    const res = attempts.filter(a => a.quiz_id === q.id);
    return card(
      h('div', { class: 'row between' }, h('h2', {}, q.title), badge(q.published ? 'Terbit' : 'Draf', q.published ? 'sukses' : 'ingat')),
      h('details', {}, h('summary', {}, `Soal (${qs.length})`),
        h('ol', {}, qs.map(x => {
          const key = keys.find(k => k.question_id === x.id);
          return h('li', {}, x.prompt, h('div', { class: 'muted' }, 'Jawaban: ' + (key ? x.options[key.correct_index] : 'belum ada')), confirmDelete('questions', { id: x.id }, 'Hapus soal ini?'));
        })),
        form(async v => {
          const options = [v.o0, v.o1, v.o2, v.o3].map(s => s.trim());
          const row = await must(sb.from('questions').insert({ quiz_id: q.id, prompt: v.prompt, options, position: qs.length }).select().single());
          const { error } = await sb.from('question_keys').insert({ question_id: row.id, correct_index: Number(v.correct) });
          if (error) { await sb.from('questions').delete().eq('id', row.id); throw error; }
          toast('Soal ditambahkan'); await render();
        }, 'Tambah soal',
          field('Pertanyaan', area('prompt', { required: true })),
          ['A', 'B', 'C', 'D'].map((l, i) => field('Pilihan ' + l, input('o' + i, { required: true }))),
          field('Jawaban benar', select('correct', [[0, 'A'], [1, 'B'], [2, 'C'], [3, 'D']])))),
      h('details', {}, h('summary', {}, `Nilai siswa (${res.length})`),
        res.length ? res.map(a => h('div', { class: 'row between' },
          h('span', {}, `${names.find(n => n.id === a.student_id)?.full_name ?? 'Siswa'}: ${a.score}`),
          btn('Izinkan ulang', async () => { if (!confirm('Hapus nilai ini agar siswa bisa mengulang?')) return; await must(sb.from('quiz_attempts').delete().eq('id', a.id)); await render(); }, 'sekunder'))) : h('p', { class: 'muted' }, 'Belum ada yang mengerjakan.')),
      h('div', { class: 'row' },
        btn(q.published ? 'Tarik kuis' : 'Terbitkan', async () => {
          if (!q.published && !qs.length) throw new Error('Tambahkan soal terlebih dahulu.');
          await must(sb.from('quizzes').update({ published: !q.published }).eq('id', q.id)); await render();
        }, 'sekunder'),
        confirmDelete('quizzes', { id: q.id }, `Hapus kuis "${q.title}" beserta nilainya?`)));
  };

  const learnerQuiz = q => {
    const qs = questions.filter(x => x.quiz_id === q.id);
    const done = attempts.find(a => a.quiz_id === q.id);
    if (done) return card(h('div', { class: 'row between' }, h('h2', {}, q.title), badge('Nilai ' + done.score, done.score >= 70 ? 'sukses' : 'ingat')), h('p', { class: 'muted' }, 'Dikerjakan ' + tanggal(done.submitted_at)));
    if (state.me.role === 'ortu') return card(h('h2', {}, q.title), badge('Belum dikerjakan', 'ingat'));
    return card(h('h2', {}, q.title), h('details', {}, h('summary', {}, `Kerjakan (${qs.length} soal, satu kali kesempatan)`),
      form(async v => {
        const score = await must(sb.rpc('submit_quiz', { p_quiz: q.id, p_answers: v }));
        toast('Alhamdulillah, nilaimu ' + score); await render();
      }, 'Kirim jawaban', qs.map((x, n) => h('fieldset', {}, h('legend', {}, `${n + 1}. ${x.prompt}`),
        x.options.map((o, i) => h('label', { class: 'option' }, input(String(x.id), { type: 'radio', value: String(i), required: true }), o)))))));
  };

  return [h('h1', {}, 'Kuis ' + className(state.classId)), adder,
    quizzes.length ? quizzes.map(isStaff() ? staffQuiz : learnerQuiz) : empty('Belum ada kuis untuk kelas ini.')];
}

/* ---------- tugas ---------- */
async function tugasView() {
  const list = await must(sb.from('assignments').select('*').eq('class_id', state.classId).order('created_at', { ascending: false }));
  let sq = list.length ? sb.from('submissions').select('*').in('assignment_id', list.map(a => a.id)) : null;
  if (sq && !isStaff()) sq = sq.eq('student_id', state.studentId);
  const subs = sq ? await must(sq) : [];
  const names = isStaff() ? await must(sb.from('profiles').select('id, full_name').eq('role', 'siswa')) : [];

  const adder = isStaff() && card(h('details', {}, h('summary', {}, '+ Beri tugas'), form(async v => {
    await must(sb.from('assignments').insert({ class_id: state.classId, title: v.title, instructions: v.instructions, due_at: v.due ? new Date(v.due).toISOString() : null }));
    toast('Tugas dibagikan'); await render();
  }, 'Bagikan tugas', field('Judul', input('title', { required: true })), field('Petunjuk', area('instructions')), field('Batas waktu', input('due', { type: 'datetime-local' })))));

  const grading = s => h('div', { class: 'card' },
    h('h3', {}, names.find(n => n.id === s.student_id)?.full_name ?? 'Siswa'),
    s.content && h('p', { class: 'pre' }, s.content),
    s.file_path && h('div', {}, fileButton('tugas', s.file_path)),
    form(async v => {
      await must(sb.from('submissions').update({ score: Number(v.score), feedback: v.feedback || null, graded_by: state.me.id }).eq('id', s.id));
      toast('Nilai disimpan'); await render();
    }, 'Simpan nilai',
      field('Nilai (0–100)', input('score', { type: 'number', min: 0, max: 100, required: true, value: s.score ?? '' })),
      field('Catatan guru', input('feedback', { value: s.feedback ?? '' }))));

  const view = a => {
    const mine = subs.filter(s => s.assignment_id === a.id);
    const head = [h('h2', {}, a.title), a.due_at && h('p', { class: 'muted' }, 'Batas: ' + tanggal(a.due_at)), a.instructions && h('p', { class: 'pre' }, a.instructions)];
    if (isStaff()) return card(head, h('details', {}, h('summary', {}, `Pengumpulan (${mine.length})`), mine.length ? mine.map(grading) : h('p', { class: 'muted' }, 'Belum ada kiriman.')), h('div', {}, confirmDelete('assignments', { id: a.id }, `Hapus tugas "${a.title}" beserta kirimannya?`)));
    const s = mine[0];
    const status = !s ? badge('Belum dikumpulkan', 'ingat') : s.score == null ? badge('Menunggu dinilai') : badge('Nilai ' + s.score, 'sukses');
    return card(head, h('div', {}, status),
      s?.feedback && h('p', {}, 'Catatan guru: ' + s.feedback),
      s?.content && h('p', { class: 'pre muted' }, 'Jawaban: ' + s.content),
      s?.file_path && h('div', {}, fileButton('tugas', s.file_path)),
      state.me.role === 'siswa' && s?.score == null && h('details', {}, h('summary', {}, s ? 'Ubah kiriman' : 'Kumpulkan'),
        form(async (v, f) => {
          const file = f.file.files[0];
          if (!v.content.trim() && !file && !s?.file_path) throw new Error('Tulis jawaban atau pilih berkas.');
          const file_path = file ? await upload('tugas', state.me.id, file) : s?.file_path ?? null;
          await must(sb.from('submissions').upsert({ assignment_id: a.id, student_id: state.me.id, content: v.content, file_path }, { onConflict: 'assignment_id,student_id' }));
          toast('Tugas terkirim'); await render();
        }, 'Kirim', field('Jawaban', area('content', { value: s?.content ?? '' })), field('Foto/PDF (opsional)', fileInput()))));
  };

  return [h('h1', {}, 'Tugas ' + className(state.classId)), adder, list.length ? list.map(view) : empty('Belum ada tugas untuk kelas ini.')];
}

/* ---------- hafalan & praktik ibadah ---------- */
const STATUS = { belum: ['Belum', ''], mengulang: ['Mengulang', 'ingat'], lancar: ['Lancar', 'sukses'] };
async function hafalanView() {
  let picker = null;
  if (isStaff()) {
    const students = await must(sb.from('profiles').select('id, full_name').eq('role', 'siswa').eq('class_id', state.classId).order('full_name'));
    if (!students.length) return [h('h1', {}, 'Hafalan & Praktik Ibadah'), empty('Belum ada siswa di kelas ini.')];
    if (!students.some(s => s.id === state.studentId)) state.studentId = students[0].id;
    picker = field('Siswa', select('siswa', students.map(s => [s.id, s.full_name]), state.studentId, { onchange: e => { state.studentId = e.target.value; guard(null, render); } }));
  }
  const grade = state.classes.find(c => c.id === state.classId).grade;
  const items = await must(sb.from('memorization_items').select('*').lte('grade', grade).order('grade').order('id'));
  const records = await must(sb.from('memorization_records').select('*').eq('student_id', state.studentId));
  const rec = id => records.find(r => r.item_id === id);
  const done = items.filter(i => rec(i.id)?.status === 'lancar').length;

  const row = i => {
    const r = rec(i.id);
    const [label, variant] = STATUS[r?.status ?? 'belum'];
    const head = h('div', { class: 'row between' }, h('span', {}, i.title, h('span', { class: 'muted' }, ` · kelas ${i.grade}`)), badge(label, variant));
    const note = r?.note && h('p', { class: 'muted' }, 'Catatan: ' + r.note);
    if (!isStaff()) return h('div', {}, head, note);
    return h('details', {}, h('summary', {}, head), form(async v => {
      await must(sb.from('memorization_records').upsert({ student_id: state.studentId, item_id: i.id, status: v.status, note: v.note || null, assessed_by: state.me.id, assessed_at: new Date().toISOString() }, { onConflict: 'student_id,item_id' }));
      toast('Penilaian disimpan'); await render();
    }, 'Simpan', field('Status', select('status', Object.entries(STATUS).map(([k, [l]]) => [k, l]), r?.status ?? 'lancar')), field('Catatan', input('note', { value: r?.note ?? '' }))));
  };

  return [h('h1', {}, 'Hafalan & Praktik Ibadah'), picker,
    card(h('strong', {}, `${done} dari ${items.length} sudah lancar`), h('progress', { class: 'progress', max: items.length || 1, value: done, 'aria-label': 'Kemajuan hafalan' })),
    [['surah', 'Surah pendek'], ['doa', 'Doa harian'], ['salat', 'Wudu dan salat']].map(([cat, title]) => {
      const group = items.filter(i => i.category === cat);
      return group.length ? card(h('h2', {}, title), group.map(row)) : null;
    }),
    isStaff() && card(h('details', {}, h('summary', {}, '+ Tambah butir hafalan'), form(async v => {
      await must(sb.from('memorization_items').insert({ title: v.title, category: v.category, grade }));
      toast('Butir ditambahkan'); await render();
    }, 'Tambah', field('Nama', input('title', { required: true })), field('Kelompok', select('category', [['surah', 'Surah pendek'], ['doa', 'Doa harian'], ['salat', 'Wudu dan salat']])))))];
}

/* ---------- akun (admin) ---------- */
async function adminCall(body) {
  const { error } = await sb.functions.invoke('admin-users', { body });
  if (!error) return;
  const detail = await error.context?.json?.().catch(() => null);
  throw new Error(detail?.error || error.message);
}
async function akunView() {
  const people = await must(sb.from('profiles').select('*').order('role').order('full_name'));
  const links = await must(sb.from('parent_students').select('*'));
  const students = people.filter(p => p.role === 'siswa');
  const studentOpts = [['', '— pilih siswa —'], ...students.map(s => [s.id, `${s.full_name} (${className(s.class_id)})`])];
  const classOpts = state.classes.map(c => [c.id, c.name]);

  const kelas = field('Kelas', select('class_id', classOpts));
  const nip = field('NIP (opsional)', input('nip'));
  const anak = field('Anak', select('student_id', studentOpts));
  const sync = role => { kelas.hidden = role !== 'siswa'; nip.hidden = role !== 'guru'; anak.hidden = role !== 'ortu'; };
  const roles = select('role', [['siswa', 'Siswa'], ['guru', 'Guru PAI'], ['ortu', 'Orang tua'], ['admin', 'Admin']], 'siswa', { onchange: e => sync(e.target.value) });
  sync('siswa');

  const adder = card(h('h2', {}, 'Buat akun'), form(async v => {
    await adminCall({ action: 'create', ...v });
    toast('Akun dibuat'); await render();
  }, 'Buat akun', field('Peran', roles), field('Nama lengkap', input('full_name', { required: true })),
    field('Nama pengguna', input('username', { required: true, pattern: '[a-z0-9._\\-]{3,40}', title: 'Huruf kecil, angka, titik, atau garis' })),
    field('Kata sandi awal (min. 8 karakter)', input('password', { required: true, minLength: 8, autocomplete: 'off' })), kelas, nip, anak));

  const person = p => {
    const kids = links.filter(l => l.parent_id === p.id);
    return card(h('details', {}, h('summary', {}, `${p.full_name} · ${p.role}${p.class_id ? ' · ' + className(p.class_id) : ''}${p.active ? '' : ' · nonaktif'}`),
      h('p', { class: 'muted' }, 'Nama pengguna: ' + p.username),
      p.role === 'siswa' && field('Pindah / naik kelas', select('class_id', classOpts, p.class_id, { onchange: e => guard(e.target, async () => { await must(sb.from('profiles').update({ class_id: Number(e.target.value) }).eq('id', p.id)); toast('Kelas diperbarui'); await render(); }) })),
      p.role === 'ortu' && h('div', { class: 'stack' },
        kids.map(l => h('div', { class: 'row between' }, h('span', {}, students.find(s => s.id === l.student_id)?.full_name ?? 'Siswa'), confirmDelete('parent_students', l, 'Lepas tautan anak ini?'))),
        form(async v => { await must(sb.from('parent_students').insert({ parent_id: p.id, student_id: v.student_id })); await render(); }, 'Tautkan anak', field('Anak', select('student_id', studentOpts, null, { required: true })))),
      form(async v => { await adminCall({ action: 'reset_password', user_id: p.id, password: v.password }); toast('Kata sandi diganti'); }, 'Ganti kata sandi', field('Kata sandi baru', input('password', { required: true, minLength: 8, autocomplete: 'off' }))),
      p.id !== state.me.id && h('div', {}, btn(p.active ? 'Nonaktifkan akun' : 'Aktifkan akun', async () => { await must(sb.from('profiles').update({ active: !p.active }).eq('id', p.id)); await render(); }, p.active ? 'bahaya' : 'sekunder'))));
  };
  return [h('h1', {}, 'Kelola akun'), adder, people.map(person)];
}

const views = { materi: materiView, kuis: kuisView, tugas: tugasView, hafalan: hafalanView, akun: akunView };
guard(null, start);
})();
