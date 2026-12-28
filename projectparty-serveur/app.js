// Dashboard of the Project Party server. This page holds no data and no secret: it shows what the database lets the signed-in
// account read, and the rules (tools/ranking/make_rules.py, `panel`) only let Antoine's. Player names come from strangers:
// everything goes through textContent, never innerHTML.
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
	live = null; events = []; seen.beat = 0;
	for (const id of ['rooms', 'events', 'log', 'numbers']) $(id).replaceChildren();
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
	const r = await fetch(`${db}/admin${where}.json?auth=${encodeURIComponent(await getToken())}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(12000) });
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
		return make('li', '', make('span', 'p', 'P' + p.slot), name(p.nick), idButton(p.uid), make('span', 'more dim', more.filter(Boolean).join(' · ')));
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
		const li = make('li', all && !p.stays ? 'out' : '', p.human ? name(p.name) : make('span', '', p.name, ' (bot)'), p.score ? ` ${p.score}` : '', all && !p.stays ? ' · éliminé' : '');
		if (p.uid) li.append(' ', make('span', 'dim', String(p.uid).slice(0, 8)));
		return li;
	}));
}
const humans = (e) => (e.ranking || []).filter((p) => p.human);
const TELL = {
	server: () => ['Serveur démarré'],
	join: (e) => [name(e.nick), ` arrive (${e.web ? 'navigateur' : 'appli'}, ${String(e.uid || 'sans ID').slice(0, 8)})`],
	left: (e) => [name(e.nick), ` part (${String(e.uid || 'sans ID').slice(0, 8)})`],
	refused: (e) => [`Entrée refusée : ${e.text}`],
	match: (e) => [`Match lancé : ${plural(humans(e).length, 'joueur', 'joueurs')}, ${plural((e.ranking || []).length - humans(e).length, 'bot', 'bots')}`],
	result: (e) => [folded(`${e.game || 'Jeu'} · manche ${(e.round || 0) + 1}`, ranking(e.ranking, true))],
	podium: (e) => [folded(['Match terminé, victoire de ', name((e.ranking || [{}])[0].name)], ranking(e.ranking, false))],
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
