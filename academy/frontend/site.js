(()=>{const root=document.documentElement,t=document.getElementById('theme'),m=document.getElementById('menu'),l=document.getElementById('links');
const sun='<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/></svg>',moon='<svg viewBox="0 0 24 24"><path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z"/></svg>';
const dark=()=>root.dataset.theme?root.dataset.theme==='dark':matchMedia('(prefers-color-scheme: dark)').matches;
const icon=()=>{t.innerHTML=dark()?sun:moon;t.setAttribute('aria-label',dark()?'Use light mode':'Use dark mode')};icon();
t.onclick=()=>{root.dataset.theme=dark()?'light':'dark';try{localStorage.theme=root.dataset.theme}catch{}icon()};
const open=v=>{l.classList.toggle('open',v);m.setAttribute('aria-expanded',v)};m.onclick=()=>open(!l.classList.contains('open'));l.onclick=()=>open(false);addEventListener('keydown',e=>e.key==='Escape'&&open(false));
l.querySelectorAll('a').forEach(a=>{if(location.pathname.endsWith(a.getAttribute('href')))a.setAttribute('aria-current','page')});
document.querySelectorAll('[data-s]').forEach(a=>{const u=SOCIAL[a.dataset.s];if(u){a.href=u;a.target='_blank';a.rel='noopener'}});
const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('rise');io.unobserve(e.target)}}));document.querySelectorAll('.card,.hero,section').forEach(x=>io.observe(x))})();