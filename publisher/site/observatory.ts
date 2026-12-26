// 远景在两种主题下共用轮廓。山脊、树线、观测站和星轨都是本地矢量，随版心缩放。
function pines(outline: number[][]) {
  return outline.map(([x, y, h]) =>
    `<path transform="translate(${x} ${y}) scale(${h / 40})" d="M0-40l-4 13 2.8-1-5 10 3.6-1-6 11 5-2-7 10H11L4-10l5 2-5-11 3 1-5.8-10L4-27Z"/>`
  ).join("");
}

export function observatory() {
  const stars = [[124,74],[172,100],[213,85],[256,41],[291,53],[340,28],[379,68],[474,67],[514,35],[561,48]];
  const sparkle = "M0-7Q.8-.8 6 0Q.8.8 0 7Q-.8.8-6 0Q-.8-.8 0-7";
  return `<svg class="sky-chart" viewBox="0 0 600 300" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="sky-haze" x2="0" y2="1">
        <stop stop-color="var(--ridge-far)" stop-opacity=".04"/><stop offset=".6" stop-color="var(--ridge-far)" stop-opacity=".22"/>
        <stop offset=".91" stop-color="var(--paper)" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="sky-fog" x2="0" y2="1">
        <stop stop-color="var(--paper)" stop-opacity="0"/><stop offset="1" stop-color="var(--paper)"/>
      </linearGradient>
      <radialGradient id="sky-halo">
        <stop stop-color="var(--sky-gold)" stop-opacity=".42"/><stop offset="1" stop-color="var(--sky-gold)" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <path fill="url(#sky-haze)" d="M0 0H600V300H0z"/>
    <g stroke="var(--sky-line)" stroke-width=".9">
      <circle cx="352" cy="190" r="165" stroke-dasharray="1.2 6" opacity=".72"/>
      <circle cx="352" cy="190" r="135" stroke-dasharray="5 5" opacity=".32"/>
      <path d="M44 191Q290 -34 606 108" opacity=".38"/>
      <path d="M64 170C244 200 395 98 530 -2" stroke-dasharray="3 6" opacity=".65"/>
      <path d="M124 74l48 26 41-15 43-44 35 12 49-25M474 67l40-32 47 13" opacity=".5"/>
    </g>
    <g fill="var(--sky-line)">
      ${stars.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 3 ? 2 : 2.8}"/>`).join("")}
      ${Array.from({ length: 42 }, (_, i) => `<circle cx="${88 + i * 107 % 496}" cy="${15 + i * i * 13 % 132}" r="${i % 3 ? .85 : 1.3}" opacity=".58"/>`).join("")}
      <path transform="translate(474 67)" d="${sparkle}"/>
      <path transform="translate(213 85)" d="${sparkle}"/>
    </g>
    <circle cx="318" cy="122" r="87" fill="url(#sky-halo)"/>
    <circle cx="318" cy="122" r="32" fill="var(--sky-gold)"/>
    <circle cx="318" cy="122" r="38" stroke="var(--sky-gold)" opacity=".65"/>
    <g stroke="var(--paper)" stroke-linecap="round" opacity=".88">
      <path stroke-width="3" d="M227 126h76m19 9h58m-109 5h58M437 111h81m-48 7h73"/>
      <path d="M209 120h67m-41 11h78m39 2h38m-111 12h52m103-39h53m16 17h67"/>
    </g>
    <path fill="var(--ridge-far)" d="M0 208l71-30 42 9 43-15 9 2 64-37 19 8 5-3 33 13 9-2 16 5 31-16 10 3 23-20 6 3 10-8 61 28 41-16 8 3 26-19 13 2 37-15 23 7V300H0Z"/>
    <path fill="var(--paper)" opacity=".52" d="M171 173l58-36 19 8 5-3 33 13-38-6-9 4-11-7-12 9-8-2zm166-25 38-23 6 3 10-8 37 17-37-10-13 9-4-3z"/>
    <path fill="var(--ridge-mid)" d="M0 154l37-4 35 7 45 27 21-4 12 6 30-4 25 9 38-14 5 3 34-14 24 3 24-13 7 3 27-10 23 6 46 17 36-2 65-32 19 2 47-20v180H0Z"/>
    <path fill="url(#sky-fog)" d="M0 151h600v100H0z"/>
    <path fill="var(--ridge-mid)" opacity=".8" d="M0 197l85-30 67 29 37 6 20 7 42-3 70-27 29 1 64-10 25-4 36 2 61 26 64-16v122H0Z"/>
    <g fill="var(--ridge-near)">
      ${pines([[284,211,19],[295,207,32],[309,203,20],[319,202,28],[328,199,16],[340,196,34],[351,194,21],[369,188,16],[390,183,26],[463,181,17],[476,187,29],[490,189,19],[505,195,28],[516,199,17],[545,203,30],[560,208,42],[574,203,29],[584,199,45]])}
      <path d="M104 243l65-14 50-3 36-16 24 2 38-12 17-4 21-4 19-9 36-8 50 2 19 7 21 3 43 16 57-10v107H0L36 265Z"/>
    </g>
    <g stroke="var(--ridge-ink)" stroke-linejoin="round" stroke-width="1.6">
      <path fill="var(--dome)" d="M380 158h33v20l-33 5zM398 143h56v33h-56z"/>
      <path fill="var(--ridge-mid)" d="M435 144h19v32h-19zM380 158h18v22l-18 3z"/>
      <path d="M398 144a28 28 0 0 1 56 0Z" fill="var(--dome)"/>
      <path fill="var(--ridge-mid)" d="M426 116a28 28 0 0 1 28 28h-12q0-22-16-28Z"/>
      <path d="M402 143q2-20 20-26M449 139h-44m-12 10h65M377 158h21"/>
      <path fill="var(--ridge-ink)" d="M413 142q0-18 11-26l5 1q-9 12-8 25z"/>
      <path d="M416 130l-17-17 6-6 16 18z" fill="var(--dome)"/>
      <path d="M398 113l8-8m-2 14 7-7m-26 44v-20m-4 6h8" stroke-width="2"/>
      <path fill="var(--sky-gold)" d="M405 156h6v7h-6zM418 156h6v7h-6zM441 156h6v7h-6zM386 165h5v6h-5z"/>
    </g>
    <g fill="var(--ridge-ink)">
      <path d="M182 274l52-26 37-1 59-20 31-8 50-8 40-12 54-8 38-10 26-18 31-6v143H182Z"/>
      ${pines([[418,215,22],[431,210,30],[441,208,18],[462,206,43],[477,201,29],[523,202,49],[537,193,37],[551,186,56],[567,179,34],[580,180,62],[597,171,43]])}
    </g>
    <path fill="url(#sky-fog)" d="M0 196h600v93H0z"/>
    <path fill="var(--paper)" d="M0 288h600v12H0z"/>
    <path d="M372 82l7 4 5-7m-21 14 5 3 5-5m14-23 5 2 4-6" stroke="var(--ridge-ink)" stroke-linecap="round" stroke-width="1.6"/>
  </svg>`;
}
