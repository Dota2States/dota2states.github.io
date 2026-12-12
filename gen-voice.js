// Генерує голосові підказки voice/*.mp3 чоловічим українським голосом (Microsoft Ostap) через edge-tts.
// Запуск після зміни назв подій у data.js:  pip install edge-tts  →  node gen-voice.js
const fs = require('fs'), vm = require('vm'), { execFileSync } = require('child_process');
const ctx = { S: {} }; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/data.js', 'utf8') + ';this.EVENTS = EVENTS;', ctx);
const src = fs.readFileSync(__dirname + '/app.js', 'utf8');
const NUM = { 5: "п'ять", 8: 'вісім', 10: 'десять', 15: "п'ятнадцять", 20: 'двадцять', 30: 'тридцять' };
const plural = n => n % 10 === 1 && n % 100 !== 11 ? 'секунду' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'секунди' : 'секунд';
const extra = [...src.matchAll(/id: '(aegis|roshmin|roshmax)', ico: '[^']*', name: '([^']*)'(?:, say: '([^']*)')?/g)].map(m => ({ id: m[1], name: m[3] || m[2] }));
const jobs = [['start', 'Таймер запущено']];
for (const e of [...ctx.EVENTS, ...extra]) for (const n of e.lead ? [e.lead] : [5, 10, 15, 20, 30]) jobs.push([`${e.id}-${n}`, `${e.name} через ${NUM[n]} ${plural(n)}`]);
fs.mkdirSync(__dirname + '/voice', { recursive: true });
for (const [f, t] of jobs) {
  execFileSync('python', ['-m', 'edge_tts', '--voice', 'uk-UA-OstapNeural', '--rate=+8%', '--text', t, '--write-media', `${__dirname}/voice/${f}.mp3`]);
  console.log(f, '—', t);
}
