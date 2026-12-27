// Ukryte okno pobierania: sam oficjalny odtwarzacz YouTube'a, wyciszony.
const params = new URLSearchParams(location.search);
const frame = document.createElement('iframe');
frame.allow = 'autoplay; encrypted-media';
const query = new URLSearchParams({ autoplay: '1', mute: '1', controls: '0', enablejsapi: '1', origin: location.origin });
frame.src = `https://www.youtube.com/embed/${encodeURIComponent(params.get('v') || '')}?${query}#quality=${params.get('q') || 'hd1080'}`;
document.body.append(frame);
