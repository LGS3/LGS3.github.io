// Offline support: the whole game is small, so cache it all and refresh in the background.
const CACHE = 'split-the-g-playable-v35';
const SHELL = ['./', 'index.html', 'photo.html', 'previous-round.html',
  'club.css', 'vision.js', 'scoring.js', 'bracket.js', 'play.js', 'wordmark.js', 'game.js', 'sound.js', 'photo-reader.js', 'score.js',
  'manifest.webmanifest',
  'art/title.webp', 'art/crest.webp', 'art/brook.webp', 'art/example-glass.webp', 'art/icon-192.png', 'art/icon-512.png',
  'audio/seat.wav', 'audio/tick.wav', 'audio/scored.wav', 'audio/review.wav', 'audio/winner.wav', 'audio/tie.wav'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  // Fresh from the network whenever there is one, so a new version shows at once; the saved copy is for when there is no signal.
  event.respondWith(caches.open(CACHE).then(async cache => {
    try { const response = await fetch(request); if (response.ok) cache.put(request, response.clone()); return response; }
    catch (error) { const cached = await cache.match(request, {ignoreSearch: true}); if (cached) return cached; throw error; }
  }));
});
