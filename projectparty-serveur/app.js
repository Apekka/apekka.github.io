// Dashboard of the Project Party server. This page holds no data and no secret: it shows what the database lets the signed-in
// account read, and the rules (tools/ranking/make_rules.py, `panel`) only let Antoine's. Player names come from strangers:
// everything goes through textContent, never innerHTML.
import { GAMES, UNITS } from './games.js';
import { CAST, ROW } from './chars.js';
const DB = 'https://project-party-app-default-rtdb.europe-west1.firebasedatabase.app';
const SDK = 'https://www.gstatic.com/firebasejs/12.14.0/';
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);   // tests only (tools/panel/test.js)
const query = new URLSearchParams(LOCAL ? location.search : '');
const db = query.get('db') || DB;
const EVERY = 3000, SILENT = 45000;
const $ = (id) => document.getElementById(id);

/** make('p', 'dim', 'text', child...) */
function make(tag, cls, ...inside) {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	e.append(...inside.filter((x) => x !== null && x !== undefined && x !== '').map((x) => x instanceof Node ? x : String(x)));
	return e;
}
const name = (n) => make('bdi', '', n || 'PLAYER');
/** The face of a character (id), nothing if unknown. */
function face(id) {
	const n = CAST.findIndex((c) => c[0] === id);
	if (n < 0) return null;
	const e = make('span', 'face');
	e.setAttribute('role', 'img');
	e.setAttribute('aria-label', e.title = CAST[n][1]);
	e.style.backgroundPosition = `${n % ROW / (ROW - 1) * 100}% ${Math.floor(n / ROW) / (Math.ceil(CAST.length / ROW) - 1) * 100}%`;
	return e;
}
/** Bots have the name of their character. */
const faceOf = (p) => face(p.char || (p.human ? '' : (CAST.find((c) => c[1] === p.name) || [])[0]));
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

// --- Sign-in ----------------------------------------------------------------------------------------------------------
let getToken = null, signOut = null;
async function start() {
	if (top !== self) return;   // never inside somebody else's page
	if (query.has('token')) {
		getToken = async () => query.get('token');
		return open('test');
	}
	const [{ initializeApp }, a] = await Promise.all([import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js')]);
	const auth = a.getAuth(initializeApp({ apiKey: 'AIzaSyBWnH5iugy75sCFMaEjRZGhKl2gORjq0VI', authDomain: 'project-party-app.firebaseapp.com', projectId: 'project-party-app' }, 'panel'));
	const provider = new a.GoogleAuthProvider();
	provider.setCustomParameters({ prompt: 'select_account' });
	signOut = () => a.signOut(auth);
	$('login').onclick = async () => {
		try { await a.signInWithPopup(auth, provider); } catch (e) {
			const why = { 'auth/operation-not-allowed': 'La connexion Google n\'est pas encore activée dans Firebase.', 'auth/unauthorized-domain': 'Ce site n\'est pas encore autorisé dans Firebase.',
				'auth/popup-blocked': 'Le navigateur a bloqué la fenêtre de connexion.', 'auth/popup-closed-by-user': '', 'auth/cancelled-popup-request': '' }[e.code];
			$('gate-text').textContent = why ?? `Connexion impossible (${e.code || e.message}).`;
		}
	};
	a.onAuthStateChanged(auth, (u) => {
		if (u) { getToken = () => u.getIdToken(); open(u.uid); } else close();
	});
}
let uid = '', session = 0;
function open(id) {
	uid = id;
	$('login').hidden = true;
	$('logout').hidden = !signOut;
	loop(++session);
}
function close() {
	session++;
	getToken = null;
	live = null; events = []; seen.beat = 0; $('ranked').open = false;
	for (const id of ['rooms', 'events', 'log', 'numbers', 'scores', 'scores-text']) $(id).replaceChildren();
	$('board').hidden = $('logout').hidden = $('code-box').hidden = true;
	$('gate').hidden = $('login').hidden = false;
	$('gate-text').textContent = 'Réservé à l\'administrateur du serveur.';
}
$('logout').onclick = () => signOut();
function refused() {
	$('board').hidden = true;
	$('gate').hidden = $('code-box').hidden = false;
	$('gate-text').textContent = 'Ce compte n\'a pas accès au serveur. Pour lui donner accès, donne ce code à Claude dans ton projet.';
	idButton(uid, uid, $('code'));
}

// --- Data -------------------------------------------------------------------------------------------------------------
let live = null, events = [];
const seen = { beat: 0, at: 0, texts: {} };
async function call(where, method = 'GET', body) {
	return ask_db(`/admin${where}`, '', method, body);
}
async function ask_db(where, more = '', method = 'GET', body) {
	const r = await fetch(`${db}${where}.json?auth=${encodeURIComponent(await getToken())}${more}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(12000) });
	if (r.status === 401 || r.status === 403) throw Object.assign(Error('refused'), { refused: true });
	if (!r.ok) throw Error('HTTP ' + r.status);
	return r.json();
}
async function loop(mine) {
	while (mine === session) {
		try {
			// The heartbeat and the state are small; the lists are only read again when something happened.
			const [beat, text] = await Promise.all([call('/beat'), call('/live')]);
			if (mine !== session) return;
			if (beat !== seen.beat) {
				if (seen.beat || Date.now() - beat < SILENT) seen.at = Date.now();
				seen.beat = beat;
			}
			live = parse(text, null);
			if (!seen.lists || Date.now() - seen.lists > 6000) {
				const [ev, log] = await Promise.all([call('/events'), $('raw').open ? call('/log') : null]);
				if (mine !== session) return;
				seen.lists = Date.now();
				if (ev !== seen.texts.events) { seen.texts.events = ev; events = parse(ev, []); showEvents(); }
				if (log && log !== seen.texts.log) { seen.texts.log = log; showLog(parse(log, [])); }
			}
			seen.net = true;
			$('gate').hidden = true;
			$('board').hidden = false;
			show();
		} catch (e) {
			if (mine !== session) return;
			if (e.refused) return refused();
			seen.net = false;
			if ($('board').hidden) $('gate-text').textContent = 'Pas de connexion, nouvel essai…'; else show();
		}
		await new Promise((r) => setTimeout(r, EVERY));
		while (document.hidden && mine === session) await new Promise((r) => document.addEventListener('visibilitychange', r, { once: true }));
	}
}
function parse(text, other) {
	try { return JSON.parse(text) ?? other; } catch { return other; }
}

// --- State ------------------------------------------------------------------------------------------------------------
const ORDERS = { start: 'Démarrage', restart: 'Relance du serveur', 'restart-all': 'Relance complète', stop: 'Arrêt' };
let waitingFor = null;   // order sent from here: {do, at}
function state() {
	if (!seen.net) return ['warn', 'Pas de connexion', 'Ce téléphone ou ce navigateur n\'arrive pas à joindre la base de données.'];
	if (!live || Date.now() - seen.at > SILENT) return ['bad', 'PC injoignable', `Le PC est éteint, en veille ou sans Internet, ou le programme de contrôle est arrêté.${seen.beat ? ` Dernier signe : ${when(seen.beat)}.` : ''}`];
	if (live.busy) return ['warn', `${ORDERS[live.busy]} en cours…`, ''];
	const p = live.parts || {};
	if (!p.game) return ['bad', 'Arrêté', 'Personne ne peut jouer en ligne.'];
	if (live.hangs) return ['bad', 'Figé', 'Le serveur tourne mais ne répond plus. Relance-le.'];
	if (!p.web || !p.tunnel) return ['warn', 'En partie en ligne', 'Les applis peuvent jouer, pas les navigateurs. « Tout relancer » répare ce cas.'];
	return ['good', 'En ligne', live.started ? `Démarré ${when(live.started)}` : 'Version du serveur sans suivi des joueurs : seul le journal technique est disponible.'];
}
let shown = '';
function show() {
	const [cls, title, more] = state(), here = cls !== 'bad' || title !== 'PC injoignable', ok = here && seen.net;
	$('status').className = cls;
	$('status-text').textContent = title;
	$('status-more').textContent = more;
	const rooms = ok && live.rooms || [], people = rooms.reduce((n, r) => n + (r.players || []).length, 0);
	const text = JSON.stringify([rooms, live && live.max, ok, live && live.started]);
	if (text !== shown) {   // not redrawn for nothing: a tap or a selection survives
		shown = text;
		const known = ok && live.started;
		$('numbers').replaceChildren(...[[people, 'Joueurs'], [`${rooms.length}${live && live.max ? ' / ' + live.max : ''}`, 'Salons'], [rooms.filter((r) => r.match).length, 'Matchs']]
			.map(([n, what]) => make('div', '', make('dt', '', what), make('dd', '', known ? n : '–'))));
		$('rooms').replaceChildren(...(rooms.length ? rooms.map(room) : [make('p', 'dim', known ? 'Aucun salon ouvert.' : 'Pas d\'information.')]));
	}
	if (waitingFor && live && live.last && live.last.at !== waitingFor.before && !live.busy) waitingFor = null;
	if (waitingFor && Date.now() - waitingFor.at > 90000 && !(live && live.busy)) waitingFor = null;
	const busy = !ok || !!waitingFor || !!live.busy, up = ok && live.parts && live.parts.game;
	for (const b of document.querySelectorAll('[data-do]')) {
		b.disabled = busy;
		b.hidden = b.dataset.do === 'start' ? !!up : ['restart', 'stop'].includes(b.dataset.do) && !up;
	}
	const l = live && live.last;
	$('order-text').textContent = waitingFor && !(live && live.busy) ? 'Ordre envoyé, le PC va le prendre…'
		: l ? `${ORDERS[l.do] || 'Dernier ordre'} : ${l.ok ? 'réussi' : 'échec, regarde le journal technique'} (${when(l.at)})` : '';
	return people;
}
function room(r) {
	const kind = r.kind === 'public' ? 'public' : 'privé';
	const what = r.match ? `Manche ${(r.round || 0) + 1}${r.game ? ' · ' + r.game : ''} · ${r.alive ?? '?'} en jeu sur ${r.total ?? '?'}, bots compris` : 'En attente du prochain match';
	const list = make('ul', 'players', ...(r.players || []).map((p) => {
		const more = [{ out: 'éliminé', waits: 'attend le prochain match', in: 'en jeu', room: p.char ? 'prêt' : 'choisit son perso' }[p.state], p.char, `niv. ${p.level}`, p.web ? 'navigateur' : 'appli'];
		return make('li', '', make('span', 'p', 'P' + p.slot), make('span', 'who', face(p.char), name(p.nick)), idButton(p.uid), make('span', 'more dim', more.filter(Boolean).join(' · ')));
	}));
	return make('article', 'card', make('h3', '', `Salon ${r.id} · ${kind}`), make('p', 'dim', what), list);
}
/** The start of an ID; a tap copies all of it. */
function idButton(id, text, b = make('button', 'id')) {
	b.textContent = text || (id ? String(id).slice(0, 8) : 'sans ID');
	b.disabled = !id;
	b.title = id ? `Copier l'ID ${id}` : '';
	b.onclick = async () => {
		const was = b.textContent;
		try { await navigator.clipboard.writeText(id); b.textContent = 'copié'; } catch { b.textContent = id; return; }
		setTimeout(() => { b.textContent = was; }, 1200);
	};
	return b;
}
function when(t) {
	const d = new Date(t), s = Math.round((Date.now() - t) / 1000), hour = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
	if (s < 60) return 'à l\'instant';
	if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
	return d.toDateString() === new Date().toDateString() ? `à ${hour}` : `le ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} à ${hour}`;
}

// --- Activity ---------------------------------------------------------------------------------------------------------
const GROUPS = { join: 'people', left: 'people', refused: 'people', match: 'games', result: 'games', podium: 'games', abandoned: 'games', error: 'errors', server: 'errors' };
let filter = 'all';
function ranking(list, all) {
	return make('ol', '', ...(list || []).map((p) => {
		const li = make('li', all && !p.stays ? 'out' : '', faceOf(p), p.human ? name(p.name) : make('span', '', p.name, ' (bot)'), p.score ? ` ${p.score}` : '', all && !p.stays ? ' · éliminé' : '');
		if (p.uid) li.append(' ', make('span', 'dim', String(p.uid).slice(0, 8)));
		return li;
	}));
}
const humans = (e) => (e.ranking || []).filter((p) => p.human);
const TELL = {
	server: () => ['Serveur démarré'],
	join: (e) => [face(e.char), name(e.nick), ` arrive (${e.web ? 'navigateur' : 'appli'}, ${String(e.uid || 'sans ID').slice(0, 8)})`],
	left: (e) => [face(e.char), name(e.nick), ` part (${String(e.uid || 'sans ID').slice(0, 8)})`],
	refused: (e) => [`Entrée refusée : ${e.text}`],
	match: (e) => [...humans(e).map(faceOf), `Match lancé : ${plural(humans(e).length, 'joueur', 'joueurs')}, ${plural((e.ranking || []).length - humans(e).length, 'bot', 'bots')}`],
	result: (e) => [folded(`${e.game || 'Jeu'} · manche ${(e.round || 0) + 1}`, ranking(e.ranking, true))],
	podium: (e) => [folded(['Match terminé, victoire de ', faceOf((e.ranking || [{}])[0]), name((e.ranking || [{}])[0].name)], ranking(e.ranking, false))],
	abandoned: () => ['Match abandonné, tout le monde est parti'],
	error: (e) => [e.text],
};
function folded(title, inside) {
	return make('details', '', make('summary', '', ...[title].flat()), inside);
}
function showEvents() {
	const list = events.filter((e) => TELL[e.k] && (filter === 'all' || GROUPS[e.k] === filter)).slice(-120).reverse();
	const open = new Set([...document.querySelectorAll('#events details[open]')].map((d) => d.closest('.event').dataset.t));
	$('events').replaceChildren(...(list.length ? list.map((e) => {
		const d = new Date(e.t), t = make('time', '', d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }));
		if (e.room) t.append(make('br'), `salon ${e.room}`);
		const line = make('div', 'event' + (e.k === 'error' ? ' bad' : ''), t, make('div', '', ...TELL[e.k](e)));
		line.dataset.t = `${e.t}${e.k}${e.room}`;
		if (open.has(line.dataset.t)) line.querySelector('details').open = true;
		return line;
	}) : [make('p', 'dim', 'Rien pour le moment.')]));
}
for (const b of document.querySelectorAll('[data-filter]')) b.onclick = () => {
	filter = b.dataset.filter;
	for (const o of document.querySelectorAll('[data-filter]')) o.setAttribute('aria-pressed', o === b);
	showEvents();
};
function showLog(lines) {
	const p = $('log'), end = p.scrollTop + p.clientHeight > p.scrollHeight - 30;
	p.textContent = lines.join('\n');
	if (end) p.scrollTop = p.scrollHeight;
}
$('raw').ontoggle = () => { seen.lists = 0; };

// --- Ranked scores ----------------------------------------------------------------------------------------------------
// /scores/<game>/<player> = the best score of each player, public. Only the rules let this account take one out.
const LAST = 50, TOP = 100;
const names = Object.keys(GAMES).sort((a, b) => GAMES[a].name.localeCompare(GAMES[b].name, 'fr'));
$('scores-game').append(new Option('Derniers scores, tous les jeux', ''), ...names.map((g) => new Option(GAMES[g].name, g)));
function scoreText(g, s) {   // as RankedRules.text() in the game
	const { fmt } = GAMES[g], n = String(s).replace(/\B(?=(\d{3})+$)/g, ' '), two = (v) => String(v).padStart(2, '0');
	if (fmt === 'time') return s >= 6000 ? `${Math.floor(s / 6000)}:${two(Math.floor(s / 100) % 60)}.${two(s % 100)}` : `${Math.floor(s / 100)}.${two(s % 100)} s`;
	return fmt === 'm' ? `${n} m` : UNITS[fmt][s > 1 ? 1 : 0].replace('{n}', n);
}
async function readScores(g, order, side, n) {
	const d = await ask_db(`/scores/${g}`, `&orderBy=${encodeURIComponent(`"${order}"`)}&${side}=${n}`);
	return Object.entries(d || {}).map(([id, e]) => ({ ...e, g, id }));
}
let reading = 0;
async function loadScores(said = '') {
	const mine = ++reading, g = $('scores-game').value;
	$('scores-text').textContent = said || 'Chargement…';
	let list;
	try {
		if (g) {
			const { low } = GAMES[g];
			list = (await readScores(g, 's', low ? 'limitToFirst' : 'limitToLast', TOP)).sort((a, b) => (low ? a.s - b.s : b.s - a.s) || a.at - b.at).slice(0, TOP);
		} else {
			list = (await Promise.all(names.map((x) => readScores(x, 'at', 'limitToLast', LAST)))).flat().sort((a, b) => b.at - a.at).slice(0, LAST);
		}
	} catch {
		if (mine === reading) $('scores-text').textContent = 'Impossible de lire les scores, réessaie.';
		return;
	}
	if (mine !== reading) return;
	$('scores-text').textContent = said || (list.length ? (g ? '' : 'Le meilleur score de chaque joueur dans chaque jeu, du plus récent au plus ancien.') : 'Aucun score pour le moment.');
	$('scores').replaceChildren(...list.map((e, i) => scoreRow(e, g ? i + 1 : 0)));
}
function scoreRow(e, place) {
	const out = make('button', 'danger', 'Retirer'), id = idButton(e.id);
	out.setAttribute('aria-label', `Retirer le score de ${e.nick}`);
	out.onclick = () => removeScore(e, place);
	const more = make('span', 'more dim', `${when(e.at)} · niv. ${e.level}`, id);
	if (!place) {   // the game: a tap opens its ranking
		const link = make('button', 'link', GAMES[e.g].name);
		link.onclick = () => { $('scores-game').value = e.g; loadScores(); };
		more.prepend(link);
	}
	return make('li', place ? 'placed' : '', place ? make('span', 'p', `n° ${place}`) : null, make('span', 'what', make('b', '', scoreText(e.g, e.s)), ' · ', face(e.char), name(e.nick)), more, out);
}
async function removeScore(e, place) {
	const what = `${scoreText(e.g, e.s)} à ${GAMES[e.g].name}`;
	$('ask-title').textContent = 'Retirer ce score ?';
	$('ask-text').replaceChildren(name(e.nick), ` : ${what}${place ? `, n° ${place}` : ''}. Il disparaît du classement pour tout le monde, et tu ne pourras pas le remettre depuis cette page.`);
	$('ask-yes').textContent = 'Retirer';
	if (!await ask()) return;
	const { s, nick, char, level, at } = e;
	try {
		// Both or nothing. Refused if the player has sent another score since this list was read.
		await ask_db('/', '', 'PATCH', { [`scores/${e.g}/${e.id}`]: null, [`removed/${e.g}/${e.id}`]: { s, nick, char, level, at, on: { '.sv': 'timestamp' } } });
		loadScores(`Score retiré : ${what}.`);
	} catch (x) {
		loadScores(x.refused ? 'Rien n\'a été retiré : ce score a changé ou n\'existe plus. La liste est à jour.' : 'Pas de réponse : vérifie dans la liste si le score est encore là.');
	}
}
$('ranked').ontoggle = () => { if ($('ranked').open) loadScores(); };
$('scores-game').onchange = $('scores-again').onclick = () => loadScores();

// --- Orders -----------------------------------------------------------------------------------------------------------
const ASK = {
	restart: ['Relancer le serveur ?', 'Le lien du jeu ne change pas.', 'Relancer'],
	'restart-all': ['Tout relancer ?', 'Relance le serveur, la page de secours et le tunnel. Le lien à partager reste le même.', 'Tout relancer'],
	stop: ['Arrêter le serveur ?', 'Plus personne ne pourra jouer en ligne avant que tu le redémarres.', 'Arrêter'],
};
for (const b of document.querySelectorAll('[data-do]')) b.onclick = async () => {
	const what = b.dataset.do, people = show();
	if (ASK[what]) {
		const [title, text, yes] = ASK[what];
		$('ask-title').textContent = title;
		$('ask-text').textContent = (people ? `${people > 1 ? `${people} joueurs sont connectés, ils seront déconnectés` : '1 joueur est connecté, il sera déconnecté'} et les matchs en cours seront perdus. ` : '') + text;
		$('ask-yes').textContent = yes;
		if (!await ask()) return;
	}
	waitingFor = { do: what, at: Date.now(), before: live && live.last && live.last.at };
	show();
	try { await call('/cmd', 'PUT', { do: what, at: { '.sv': 'timestamp' } }); } catch (e) {
		waitingFor = null;
		show();
		$('order-text').textContent = e.refused ? 'Un ordre est déjà en attente, réessaie dans une minute.' : 'L\'ordre n\'est pas parti, vérifie ta connexion.';
	}
};
function ask() {
	const d = $('ask');
	return new Promise((r) => {
		$('ask-yes').onclick = () => { d.close(); r(true); };
		$('ask-no').onclick = () => { d.close(); r(false); };
		d.oncancel = () => r(false);
		d.showModal();
	});
}
start().catch((e) => { $('gate-text').textContent = `La page n'a pas pu démarrer (${e.message}).`; });
