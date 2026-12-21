// A tilted magnetic dipole. Project field lines r = r0 sin²(theta) from
// several longitudes, then add the two polar jets. Render once, even on resize.
export function drawPulsar(canvas) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const tau = 2 * Math.PI;
  const scale = 2;
  canvas.width = 800 * scale;
  canvas.height = 660 * scale;
  ctx.scale(scale, scale);
  let seed = 7201;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const blue = "37,142,255", ice = "162,246,255", teal = "17,243,195";

  function glow(x, y, radius, rgb, alpha) {
    const color = ctx.createRadialGradient(x, y, 0, x, y, radius);
    for (const [offset, amount] of [[0, 1], [.22, .51], [.52, .17], [1, 0]]) {
      color.addColorStop(offset, "rgba(" + rgb + "," + amount * alpha + ")");
    }
    ctx.fillStyle = color;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  function stroke(rgb, width, alpha) {
    ctx.strokeStyle = "rgba(" + rgb + "," + alpha + ")";
    ctx.lineWidth = width;
    ctx.stroke();
  }
  function star(x, y, size, brightness) {
    if (size > 1.1) glow(x, y, size * 6, ice, brightness * .37);
    ctx.fillStyle = "rgba(196,241,255," + brightness + ")";
    ctx.beginPath();
    ctx.arc(x, y, size, 0, tau);
    ctx.fill();
  }

  ctx.globalCompositeOperation = "lighter";
  ctx.translate(400, 329);
  glow(0, 0, 350, blue, .18);
  glow(0, 0, 255, teal, .1);
  for (let i = 0; i < 1400; ++i) {
    const x = random() * 790 - 395, y = random() * 650 - 325;
    const fade = Math.max(0, 1 - (x / 397) ** 4 - (y / 325) ** 4);
    star(x, y, .28 + random() ** 9 * 1.13, random() * fade * .82);
  }
  for (const r of [178, 234, 292]) {
    ctx.beginPath();
    ctx.setLineDash(r === 234 ? [] : [2, 6]);
    ctx.arc(0, 0, r, 0, tau);
    stroke(ice, .8, .14);
  }
  ctx.setLineDash([]);
  for (let i = 0; i < 120; i++) {
    const mark = i % 5 === 0;
    ctx.rotate(tau / 120);
    ctx.beginPath();
    ctx.moveTo(0, 234);
    ctx.lineTo(0, mark ? 242 : 237);
    stroke(ice, .9, mark ? .42 : .21);
  }
  ctx.rotate(.61);
  for (const sign of [-1, 1]) {
    ctx.save();
    ctx.scale(sign, sign);
    // The distant end of each jet fades into the surrounding sky.
    glow(0, -100, 146, blue, .13);
    for (let i = 0; i < 360; i++) {
      const d = 110 + random() * 310;
      const x = (random() - random()) * (i < 300 ? .046 : .185) * d;
      const color = ctx.createLinearGradient(0, 0, 0, -d);
      const intensity = i < 300 ? .036 : .012;
      color.addColorStop(0, "rgba(33,245,218," + intensity + ")");
      color.addColorStop(.58, "rgba(59,177,255," + intensity + ")");
      color.addColorStop(1, "rgba(41,142,255,0)");
      ctx.strokeStyle = color;
      ctx.lineWidth = i < 300 ? 1.7 : 6;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(x, -d);
      ctx.stroke();
    }
    for (let i = 0; i < 680; ++i) {
      const d = random() * 337;
      star((random() - random()) * (.09 * d + 5), -d, .22 + random() * .83, random() * (1 - d / 337));
    }
    ctx.restore();
  }

  // Magnetic arcs at different depths share the star at the origin.
  function field(radius, azimuth, alpha, width, color) {
    ctx.beginPath();
    for (let step = 0; step <= 96; step++) {
      const theta = Math.PI * step / 96;
      const r = radius * Math.sin(theta) ** 2;
      const x = r * Math.sin(theta), y = r * Math.cos(theta);
      ctx.lineTo(x * Math.cos(azimuth), y * .968 + x * Math.sin(azimuth) * .25);
    }
    stroke(color, width, alpha);
  }
  for (const side of [0, Math.PI]) {
    for (let lane = 0; lane < 9; lane++) {
      const radius = 76 + lane * 27;
      const phase = Math.sin(lane * .83) * .46;
      for (let i = 0; i < 24; i++) {
        field(radius + random() * 13, side + phase + (random() - .5) * .32,
          random() * .065, .64, lane < 5 ? teal : blue);
      }
      field(radius, side + phase, .34, .85, lane % 2 ? teal : ice);
    }
  }
  // The equatorial rings are foreshortened by the same inclination.
  for (let i = 0; i < 88; i++) {
    const r = 120 + random() * 160;
    ctx.beginPath();
    ctx.ellipse(0, 0, r, r * .25, 0, 0, tau);
    stroke(i % 3 === 0 ? ice : teal, random() * 1.2, i % 14 === 0 ? .4 : .045);
  }
  for (let i = 0; i < 3700; i++) {
    const a = random() * tau, r = 84 + random() * 206;
    star(r * Math.cos(a), r * .25 * Math.sin(a) + (random() - random()) * 13,
      .19 + random() ** 3 * .8, random() * .73);
  }
  glow(0, 0, 171, teal, .4);
  glow(0, 0, 88, blue, .63);
  glow(0, 0, 55, ice, .8);
  glow(0, 0, 43, ice, 1);
  ctx.fillStyle = "white";
  ctx.beginPath();
  ctx.arc(0, 0, 19, 0, tau);
  ctx.fill();

  for (const [r, a] of [[234, 3.17], [234, 5.73], [178, .82], [292, 2.05]]) {
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    glow(x, y, 19, teal, .58);
    star(x, y, 2.6, 1);
    ctx.beginPath();
    ctx.arc(x, y, 7.4, 0, tau);
    stroke(teal, 1, .48);
  }
}
