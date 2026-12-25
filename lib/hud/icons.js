/* Flat little pictures for the quick bar and the inventory (24 x 24). */
const I = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
const D = '#24331c';
const gun = (c, body) => I(`<g stroke="${D}" stroke-width="1.3" stroke-linejoin="round" fill="${c}">${body}</g>`);
export const ICONS = {
  hand: I(`<path d="M7 12V6.500a1.500 1.500 0 0 1 3 0V5a1.500 1.500 0 0 1 3 0v1a1.500 1.500 0 0 1 3 0v2a1.500 1.500 0 0 1 3 0v6c0 4-2.500 7-6 7s-5-1.500-6.500-4L4 13.500c-.8-1.500 1-2.600 2-1.500z" fill="#e9b98e" stroke="${D}" stroke-width="1.400" stroke-linejoin="round"/>`),
  pistol: gun('#6d7780', '<path d="M3 7h17v4h-8l-1 2H9l-1.500 6H4l1.500-8H3z"/>'),
  shotgun: gun('#8a5a2c', '<path d="M1 14l5-4h4v3L5 17H2z"/><path fill="#6d7780" d="M9 9h14v2H9z"/><path d="M13 11h6v2h-6z"/>'),
  rifle: gun('#5f6f4a', '<path d="M1 10h5l2-1h9v3H8l-3 3H1z"/><path fill="#6d7780" d="M17 9.500h6v1.500h-6zM8 6h6v2H8z"/>'),
  ak47: gun('#9a5a2c', '<path d="M1 9h5v3l-4 3H1z"/><path fill="#59626a" d="M6 8h12v3H6zM18 9h5v1.300h-5z"/><path fill="#59626a" d="M11 11h3l2.500 6H13z"/><path d="M7 11h2l-1 4H6z"/>'),
  biggame: gun('#6b3f22', '<path d="M1 11l6-2h4v3H7l-4 4H1z"/><path fill="#59626a" d="M10 9h13v2.500H10zM9 5.500h8V8H9z"/>'),
  frost: gun('#7fc4e8', '<path d="M1 9h6l2-1h9v4H9l-3 4H2z"/><path fill="#d9f1ff" d="M18 9h5v2h-5zM10 5h5v2h-5z"/>'),
  sandstorm: gun('#d9b36a', '<path d="M1 9h5l1-2h10v5H6l-2 4H1z"/><path fill="#6d7780" d="M17 8.500h6v2h-6z"/><path fill="#8a6a2c" d="M9 12h6v5H9z"/>'),
  rpg: gun('#5f6f4a', '<path d="M2 9h14v4H2z"/><path fill="#b8392c" d="M16 7.500l6 3.500-6 3.500z"/><path d="M8 13h2l-1 5H7z"/>'),
  sword: I(`<g stroke="${D}" stroke-width="1.300" stroke-linejoin="round"><path fill="#d7e6ea" d="M20 3l-1 5-8.500 8.500-3-3L16 5z"/><path fill="#f1c24b" d="M5 12l7 7-1.500 1.500-7-7z"/><path fill="#8a5a2c" d="M5.500 16.500l2 2L4 22l-2-2z"/></g>`),
  rod: I(`<g fill="none" stroke-linecap="round"><path d="M4 21L18 4" stroke="${D}" stroke-width="3.600"/><path d="M4 21L18 4" stroke="#b07a3a" stroke-width="1.800"/><path d="M18 4c3 3 2 7 2 10" stroke="${D}" stroke-width="1.200"/><path d="M20 14v3a2 2 0 0 1-3.500 1" stroke="#b8392c" stroke-width="1.800"/></g>`),
  bag: I(`<g stroke="${D}" stroke-width="1.400" stroke-linejoin="round"><path fill="none" d="M9 6V4.500a3 3 0 0 1 6 0V6"/><path fill="#a8642f" d="M6 6h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"/><path fill="#d08a4a" d="M7.500 13h9v5h-9z"/><path fill="#f1c24b" d="M11 12h2v3h-2z"/></g>`),
  armor: I(`<path fill="#9fb4c4" stroke="${D}" stroke-width="1.400" stroke-linejoin="round" d="M12 2l8 3v6c0 5-3.500 9-8 11-4.500-2-8-6-8-11V5z"/><path fill="#d7e6ea" d="M12 4.500V19c-3-1.700-5.500-4.500-5.500-8V6.600z"/>`),
  meat: I(`<g stroke="${D}" stroke-width="1.300" stroke-linejoin="round"><path fill="#fff7dc" d="M4 17l4-3 2 2-3 4a2 2 0 0 1-3-1 2 2 0 0 1 0-2z"/><path fill="#b8492c" d="M9 7c3-5 10-5 12-1s-1 10-6 11c-4 .700-8-5-6-10z"/><path fill="#e88a6a" stroke="none" d="M12 7c1.500-2 4-2.500 5.500-1.500-2 0-4 1.500-4.500 4z"/></g>`),
  fish: I(`<g stroke="${D}" stroke-width="1.300" stroke-linejoin="round"><path fill="#5f9fc0" d="M2 7l5 4c3-5 11-5 15 1-4 6-12 6-15 1l-5 4 1.500-5z"/><circle cx="17.500" cy="11" r="1" fill="${D}" stroke="none"/></g>`),
  apple: I(`<path fill="#d8342b" stroke="${D}" stroke-width="1.300" d="M12 8c3-3 8-1 8 4s-4 9-6 9c-1 0-1-.500-2-.500s-1 .500-2 .500c-2 0-6-4-6-9s5-7 8-4z"/><path fill="#4f9a34" stroke="${D}" stroke-width="1" d="M12 7c0-3 2-5 5-5 0 3-2 5-5 5z"/>`),
  strawberry: I(`<path fill="#e23a4a" stroke="${D}" stroke-width="1.300" stroke-linejoin="round" d="M4 9c2-3 14-3 16 0 1 5-5 12-8 12S3 14 4 9z"/><path fill="#3f8a2c" stroke="${D}" stroke-width="1" stroke-linejoin="round" d="M12 3l1.500 3L18 6l-3 3.500-3-1.500-3 1.500L6 6l4.500 0z"/><path stroke="#ffe08a" stroke-width="1.400" stroke-linecap="round" d="M8.500 12.500v.1M12 12v.1M15.500 12.500v.1M10 16v.1M14 16v.1"/>`),
  blackberry: berries('#4a2f5a', '#7a5a92'),
  blueberry: berries('#4a6ad8', '#9ab0ff'),
  berry: berries('#9a3ac0', '#d08af0'),
  oak: I(`<g stroke="${D}" stroke-width="1.300" stroke-linejoin="round"><path fill="#b07a3a" d="M6 11h12c0 5-3 8-6 10-3-2-6-5-6-10z"/><path fill="#6b4a26" d="M4 11c0-4 3-6 8-6s8 2 8 6z"/><path fill="none" stroke-width="2" d="M12 5V2.500"/></g>`),
  map: I(`<g stroke="${D}" stroke-width="1.300" stroke-linejoin="round"><path fill="#8cc06a" d="M2 6l6-2 8 3 6-2v13l-6 2-8-3-6 2z"/><path fill="none" d="M8 4v13M16 7v13"/></g>`),
};
function berries(c, hi) {
  const b = (x, y) => `<circle cx="${x}" cy="${y}" r="4" fill="${c}" stroke="${D}" stroke-width="1.300"/><circle cx="${x - 1.200}" cy="${y - 1.300}" r="1" fill="${hi}"/>`;
  return I(`<path fill="#4f9a34" stroke="${D}" stroke-width="1" d="M12 7c-4 0-6-2-6-4 4-1 6 1 6 4zm0 0c3 0 5-1.500 6-4-4-1-6 1-6 4z"/>${b(8, 11)}${b(16, 11)}${b(12, 17)}`);
}
