/* Shaders du paysage (voir world.ts). Le terrain est calculé une fois dans des textures (relief, ombres),
   puis chaque image ne fait que l'éclairer : le coût au repos reste faible. */

/** Projection simple : la caméra regarde toujours droit devant, `u_yh` est l'horizon en pixels. */
const COMMON = `#version 300 es
precision highp float;
uniform vec2 u_res; uniform vec3 u_cam; uniform float u_f; uniform float u_yh; uniform float u_half; uniform float u_time;
// Plus de la moitié de la texture sert au premier plan (z > -4.5) : c'est là que l'œil regarde.
const float ZF = 1.8, ZM = -4.5, VM = .58, A = 4.56, B = 41.;
const float PZ = -1.5; // profondeur des sommets du mois
float zOf(float v) { float t = max(0., v - VM) / (1. - VM); return v < VM ? ZF + (ZM - ZF) * v / VM : ZM - A * t - B * t * t; }
float vOf(float z) { return z > ZM ? (ZF - z) / (ZF - ZM) * VM : VM + (1. - VM) * (sqrt(A * A + 4. * B * (ZM - z)) - A) / (2. * B); }
float hw(float z) { return u_half * (12. - z) / 12. + 3.; }
vec2 toUv(vec2 p) { return vec2(p.x / hw(p.y) * .5 + .5, vOf(p.y)); }
vec4 view(vec3 p) {
  float d = u_cam.z - p.z;
  return vec4((p.x - u_cam.x) * 2. * u_f / u_res.x, (1. - 2. * u_yh / u_res.y) * d - (u_cam.y - p.y) * 2. * u_f / u_res.y, (80.5 * d - 80.) / 79.5, d);
}
float hash(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = p - i; f = f * f * f * (f * (f * 6. - 15.) + 10.);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
const mat2 R = mat2(.8, .6, -.6, .8);
float fbm(vec2 p) { float s = 0., a = .5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = R * p * 2.03; a *= .5; } return s; }
/** Bruit et sa pente. */
vec3 noised(vec2 p) {
  vec2 i = floor(p), f = p - i, u = f * f * f * (f * (f * 6. - 15.) + 10.), du = 30. * f * f * (f * (f - 2.) + 1.);
  float a = hash(i), b = hash(i + vec2(1, 0)), c = hash(i + vec2(0, 1)), d = hash(i + 1.);
  return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y, du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
}
/** Arêtes érodées (0 à 1) : chaque détail s'efface là où la pente est déjà forte, comme sous l'effet de l'eau et de la glace. */
float alps(vec2 p, int oct) {
  float s = 0., a = .5, w = 1.; vec2 d = vec2(0.);
  for (int i = 0; i < oct; i++) {
    vec3 n = noised(p); float k = 2. * n.x - 1., r = 1. - sqrt(k * k + .0016);
    d += -sign(k) * 2. * n.yz * a; s += a * r * w / (1. + dot(d, d) * .55); w = clamp(r * 1.5, .25, 1.);
    p = R * p * 2.03; a *= .5;
  }
  return s * 1.35;
}
/** Le sentier longe la rive ; aucun arbre ne pousse dessus. */
float path(vec2 p) { return p.y - .3 - .07 * sin(p.x * 2.3) - .03 * sin(p.x * 6.1 + 1.); }
/** Où pousse la forêt (0 à 1), hors altitude. */
float woods(vec2 p) { return smoothstep(.4, .52, fbm(p * 1.5 + 5.)); }
`;

export const QUAD = `#version 300 es
in vec2 a_uv; out vec2 v_uv; void main() { v_uv = a_uv; gl_Position = vec4(a_uv * 2. - 1., 0., 1.); }`;

/** Relief : normale (xyz) et altitude (w). Un sommet par jour en z = 0, les chaînes lointaines derrière. */
export const BAKE = COMMON + `
in vec2 v_uv; out vec4 o;
uniform float u_day[31]; uniform int u_n; uniform float u_wide; uniform float u_trees;
float land(vec2 p) {
  float d = 0., near = 1., big = 0.;
  if (p.y > -5.) {
    float warp = alps(p * .85 + 2.3, 5);
    for (int i = 0; i < u_n; i++) {
      float H = u_day[i], r = (.42 + H * 1.12) * u_wide;
      vec2 q = p - vec2(((float(i) + .5) / float(u_n) * 2. - 1.) * u_half * .97 * (12. - PZ) / 12., PZ);
      float l = length(q * vec2(1., .92)) / r;
      if (l > 1.6) continue;
      // Les éperons rocheux partent du sommet : ils déforment le cône sans déplacer sa pointe.
      l *= 1. + (.52 - warp) * 1.25 * smoothstep(0., .5, l);
      float c = max(0., 1. - l), v = H * (c * c * .45 + c * .55);
      if (v > d) { d = v; near = l; big = H; }
    }
    // L'érosion ne fait que creuser : l'altitude du sommet reste celle de la journée.
    float cuts = 1. - alps(p * 2.1 + 7., 8);
    d -= min(d * .72, cuts * big * .5 * smoothstep(0., .3, near) * smoothstep(1.05, .5, near) + cuts * .05 * step(.01, d));
  }
  d *= smoothstep(.5, -.55, p.y); // la rive reste praticable : le sentier y passe
  float shore = smoothstep(1.05, .1, p.y + (noise(vec2(p.x * 1.4, 3.)) - .5) * .5);
  float hills = .015 + .3 * fbm(p * .9 + 1.) * smoothstep(1., -1.2, p.y) + .09 * alps(p * 1.6, 5);
  float h = mix(-.3, hills, shore) + d;
  h += smoothstep(-3.4, -9., p.y) * 1.05 * pow(alps(p * .3 + 3.1, 8), 1.3);
  h += smoothstep(-12., -28., p.y) * 2.35 * pow(alps(p * .105 + 11.7, 8), 1.45);
  // Sapins : de vraies petites pointes, visibles en silhouette et dans les ombres
  if (u_trees > .5 && p.y > -6.) {
    vec2 g = p * vec2(27., 24.), c = floor(g); float s = hash(c), t = length(g - c - .5 - .5 * (vec2(hash(c + 3.), hash(c + 7.)) - .5));
    h += (.055 + .05 * s) * max(0., 1. - t * 2.1) * step(.22, s) * woods(p) * smoothstep(.05, .1, abs(path(p))) * smoothstep(.03, .07, h) * smoothstep(.62, .42, h + (s - .5) * .2);
  }
  return h;
}
void main() {
  float z = zOf(v_uv.y); vec2 p = vec2((v_uv.x * 2. - 1.) * hw(z), z);
  float e = .006 + max(0., -z) * .0028, h = land(p);
  vec3 n = normalize(vec3(h - land(p + vec2(e, 0.)), e, h - land(p + vec2(0., e))));
  o = vec4(n, h);
}`;

/** Ombres portées du soleil et creux des vallées. */
export const SHADE = COMMON + `
in vec2 v_uv; out vec4 o; uniform sampler2D u_land; uniform vec3 u_sun;
void main() {
  float z = zOf(v_uv.y); vec2 p = vec2((v_uv.x * 2. - 1.) * hw(z), z);
  float h = texture(u_land, v_uv).w, lit = 1., t = .018 + max(0., -z) * .008, avg = 0.;
  for (int i = 0; i < 34; i++) {
    vec3 q = vec3(p.x, h, p.y) + u_sun * t; vec2 uv = toUv(q.xz);
    if (uv.x < 0. || uv.x > 1. || q.z > ZF) break;
    lit = min(lit, .5 + (q.y - texture(u_land, uv).w) * 7. / (t + .12)); t *= 1.17;
  }
  float r = .16 + max(0., -z) * .03;
  for (int i = 0; i < 8; i++) { float a = float(i) * .785; avg += texture(u_land, toUv(p + vec2(cos(a), sin(a)) * r)).w; }
  o = vec4(clamp(lit, 0., 1.), clamp(1. - (avg / 8. - h) / r * 1.3, .18, 1.), 0., 1.);
}`;

/** Ciel : couleurs de l'heure, astre, étoiles, aurore, voiles de nuages, et le titre, planté derrière les montagnes. */
const SKY = `
uniform vec3 u_s1; uniform vec3 u_s2; uniform vec3 u_s3; uniform float u_night; uniform vec2 u_orb; uniform sampler2D u_text; uniform float u_ink; uniform float u_slide;
vec3 sky(vec2 px, float title) {
  float t = clamp(px.y / u_yh, 0., 1.2);
  vec3 c = mix(u_s1, u_s2, smoothstep(0., .52, t)); c = mix(c, u_s3, smoothstep(.45, 1., t));
  float d = length(px - u_orb);
  c += mix(vec3(1., .72, .38), vec3(.45, .6, .85), u_night) * (exp(-d / 46.) * .5 + exp(-d / 230.) * .24);
  if (u_night > .01) {
    vec2 g = floor(px / 5.); float s = hash(g);
    c += u_night * step(.99, s) * smoothstep(1.3, .5, length(fract(px / 5.) - .5) * 5.) * (.45 + .55 * sin(u_time * 1.4 + s * 9000.)) * (1. - smoothstep(.5, .95, t));
    float x = px.x / u_res.x, w = fbm(vec2(x * 3.2 + u_time * .025, u_time * .05)), b = .22 + w * .42;
    float a = smoothstep(b + .03, b - .015, t) * exp(-max(0., b - t) * 5.5) * (.45 + .55 * noise(vec2(x * 46. + w * 9., u_time * .32)));
    c += u_night * a * smoothstep(.25, .6, noise(vec2(x * 2.6 - u_time * .02, 4.))) * mix(vec3(.1, .75, .5), vec3(.36, .28, .8), clamp((b - t) * 3.2, 0., 1.)) * .62;
  }
  float cl = fbm(vec2(px.x / 420. + u_time * .008, px.y / 90. + 2.));
  c = mix(c, mix(vec3(1.), u_s3, .45), smoothstep(.52, .86, cl) * mix(.42, .1, u_night) * smoothstep(.1, .5, t));
  float disc = smoothstep(21., 19.5, d);
  float moon = disc * smoothstep(17.5, 19.5, length(px - u_orb - vec2(9., -5.)));
  c = mix(c, mix(vec3(1., .93, .68), vec3(.94, .96, 1.), u_night), mix(disc, moon, u_night));
  return mix(c, vec3(1.), texture(u_text, vec2(px.x - u_slide, px.y) / u_res).a * u_ink * title);
}`;
export const SKY_FRAG = COMMON + SKY + `
in vec2 v_uv; out vec4 o; void main() { o = vec4(sky(vec2(v_uv.x, 1. - v_uv.y) * u_res, 1.), 1.); }`;

export const LAND_VERT = COMMON + `
in vec2 a_uv; uniform sampler2D u_land; uniform float u_flip; out vec2 v_uv; out vec3 v_p;
void main() {
  float z = zOf(a_uv.y); v_uv = a_uv; v_p = vec3((a_uv.x * 2. - 1.) * hw(z), texture(u_land, a_uv).w, z);
  gl_Position = view(v_p * vec3(1., u_flip, 1.));
}`;
export const LAND_FRAG = COMMON + `
in vec2 v_uv; in vec3 v_p; out vec4 o;
uniform sampler2D u_land; uniform sampler2D u_shade; uniform vec3 u_sun; uniform vec3 u_light; uniform vec3 u_amb; uniform vec3 u_haze; uniform float u_flip; uniform float u_night;
uniform float u_line; uniform vec3 u_grass; uniform vec3 u_wood; uniform vec3 u_man; uniform float u_fine; uniform float u_trail; uniform float u_far;
void main() {
  if (v_p.y < -.02) discard;
  vec4 L = texture(u_land, v_uv); vec3 n = normalize(L.xyz); vec2 S = texture(u_shade, v_uv).xy;
  float h = v_p.y, d = u_cam.z - v_p.z, far = smoothstep(2.5, 10., -v_p.z);
  // Coordonnées qui suivent la paroi : le grain de la roche ne s'étire pas dans les pentes.
  vec2 g = abs(n.x) > abs(n.z) ? vec2(v_p.z, h) : vec2(v_p.x, h); g = mix(v_p.xz, g, step(n.y, .62));
  float zoom = mix(1., .3, far), fine = noise(g * 62. * zoom), mid = fbm(g * 8. * zoom), grain = noise(g * 140. * zoom);
  float steep = 1. - n.y;
  n = normalize(n + vec3(noise(g * 44. * zoom + 3.) - .5, 0., noise(g * 44. * zoom + 19.) - .5) * mix(.16, .55, smoothstep(.2, .5, steep)));
  // Roche litée, prairie, forêt, neige : la limite de la neige suit la saison du mois affiché.
  float bed = noise(vec2(h * 19. + v_p.x * 1.6 + mid * 3.5, 1.));
  vec3 c = mix(vec3(.105, .105, .118), vec3(.3, .275, .25), bed * .55 + mid * .5) * (.7 + .6 * grain);
  float line = u_line + far * u_far;
  c = mix(c, u_grass * (.5 + .55 * mid + .25 * fine), smoothstep(.42, .24, steep + (mid - .5) * .25) * smoothstep(line + .2, line - .4, h));
  float tree = woods(v_p.xz) * smoothstep(.05, .1, abs(path(v_p.xz))) * smoothstep(.66, .4, h + (mid - .5) * .3) * smoothstep(.025, .05, h) * (1. - far);
  tree = max(tree, far * smoothstep(1.25, .7, h + (mid - .5) * .5) * smoothstep(.36, .5, fbm(v_p.xz * .9)) * .85);
  float hold = 1. - smoothstep(.36, .56, steep + (mid - .5) * .34 - (S.y - .62) * .22 + (fine - .5) * .08);
  float snow = smoothstep(line - .14, line + .14, h + (mid - .5) * .5) * hold;
  c = mix(c, vec3(.8, .845, .92), snow);
  // Dans la forêt, la neige ne reste que sur la pointe des branches.
  c = mix(c, u_wood * (.35 + .9 * fine) + snow * smoothstep(.62, .9, fine) * .32 * u_fine, tree * .93);
  c = mix(c, vec3(.17, .165, .16), smoothstep(.035, .0, h) * .8);
  // Ombre portée du randonneur, couchée à l'opposé du soleil
  vec2 away = -normalize(u_sun.xz), to = v_p.xz - u_man.xy; float along = clamp(dot(to, away), 0., u_man.z * 1.3);
  float man = smoothstep(u_man.z * .13, u_man.z * .05, length(to - away * along)) * .75 * step(.001, u_man.z);
  float lit = max(0., dot(n, u_sun)) * S.x * (1. - man);
  c *= u_light * lit * 1.75 + u_amb * (.45 + .55 * n.y) * S.y * .8;
  c = pow(1. - exp(-c * 1.3), vec3(1. / 2.2));
  // Trace de pas, du début du mois à aujourd'hui : neige tassée en hiver, terre battue en été
  float w = path(v_p.xz), side = sign(w) * .5, foot = length(vec2(fract(v_p.x * 11. + side * .5) - .5, (abs(w) - .009) * 52.) * vec2(1.5, 1.));
  float worn = smoothstep(.034, .012, abs(w)) * .38 + smoothstep(.55, .3, foot) * .42;
  c = mix(c, mix(vec3(.36, .27, .19), vec3(.34, .42, .56), snow) * mix(1., .5, u_night), worn * step(v_p.x, u_trail) * step(.012, h) * (1. - far));
  // L'air : les lointains prennent la couleur de l'horizon, la brume dort dans les vallées
  float air = 1. - exp(-max(0., d - 13.) * .036);
  float mist = exp(-max(0., h) * 2.3) * smoothstep(14.5, 20., d) * (.5 + .6 * fbm(vec2(v_p.x * .5 + u_time * .04, v_p.z * .4)));
  c = mix(c, u_haze, clamp(air * .74 + mist * .55, 0., .95));
  o = vec4(c, 1.);
}`;

/** Le lac : reflète la scène retournée (texture u_mirror) à travers des rides. */
export const LAKE_VERT = COMMON + `
in vec2 a_uv; out vec3 v_p; void main() { v_p = vec3((a_uv.x * 2. - 1.) * 40., 0., mix(9., -5., a_uv.y)); gl_Position = view(v_p); }`;
export const LAKE_FRAG = COMMON + SKY + `
in vec3 v_p; out vec4 o; uniform float u_px; uniform sampler2D u_mirror; uniform vec3 u_deep; uniform sampler2D u_land;
void main() {
  vec2 px = vec2(gl_FragCoord.x / u_px, u_res.y - gl_FragCoord.y / u_px); float d = u_cam.z - v_p.z;
  vec2 q = v_p.xz * vec2(1.6, 5.); float t = u_time * .35;
  vec2 r = vec2(noise(q + t) - noise(q * 1.7 - t * .8 + 9.), noise(q * 1.3 + vec2(-t, t) + 4.) - noise(q * 2.6 + t + 17.));
  vec2 bend = r * vec2(5., 13.) * (12. / d);
  vec2 at = px + bend; vec4 m = texture(u_mirror, vec2(at.x, u_res.y - at.y) / u_res);
  vec3 c = mix(sky(vec2(at.x, max(2., 2. * u_yh - at.y)), .55), m.rgb, m.a);
  float deep = smoothstep(11.6, 7., d);
  c = mix(c * vec3(.86, .92, .96), u_deep, .16 + .5 * deep);
  c += smoothstep(.62, .95, noise(q * vec2(.7, 2.) + t * 2.)) * .07 * (1. - u_night * .6);
  float bank = texture(u_land, toUv(v_p.xz)).w;
  c = mix(c, mix(u_s3, vec3(1.), .5), smoothstep(-.1, -.01, bank) * step(v_p.z, ZF) * .3 * (.7 + .3 * sin(u_time * 1.2 + bank * 60.)));
  o = vec4(c, 1.);
}`;

/** Éléments debout, face à la caméra : le randonneur et les nuages des jours en retard. */
export const STAND_VERT = COMMON + `
in vec2 a_uv; out vec2 v_uv; out vec2 v_q; uniform sampler2D u_land; uniform vec4 u_at; uniform vec2 u_size; uniform float u_flip;
void main() {
  float y = u_at.y < -.5 ? texture(u_land, toUv(u_at.xz)).w : u_at.y;
  v_uv = a_uv; v_q = vec2(u_at.x, 0.); gl_Position = view(vec3(u_at.x + (a_uv.x - .5) * u_size.x, (y + a_uv.y * u_size.y) * u_flip, u_at.z));
}`;
export const CLOUD_FRAG = COMMON + `
in vec2 v_uv; in vec2 v_q; out vec4 o; uniform vec3 u_haze; uniform float u_night;
void main() {
  vec2 p = v_uv * 2. - 1.; float n = fbm(v_uv * vec2(4.5, 3.) + v_q * 3. + vec2(u_time * .06, 0.));
  float a = smoothstep(.12, .62, (1. - dot(p * vec2(1., 1.15), p * vec2(1., 1.15))) * (.35 + n * 1.25) - .14) * .93;
  vec3 c = mix(vec3(.23, .27, .34), mix(vec3(.72, .77, .84), u_haze, .3), smoothstep(-.5, .75, p.y + (n - .5) * 1.7)) * mix(1., .5, u_night);
  o = vec4(c * a, a);
}`;

/** Le randonneur : un volume (champ de distance) de 1,80 m, animé par sa marche et éclairé par le soleil du paysage. */
export const HIKER_FRAG = COMMON + `
in vec2 v_uv; in vec2 v_q; out vec4 o;
uniform vec3 u_sun; uniform vec3 u_light; uniform vec3 u_amb; uniform float u_phase; uniform float u_go; uniform float u_pix;
vec3 hipL, hipR, kneeL, kneeR, footL, footR, armL, armR, elbL, elbR, handL, handR; float bob;
float cone(vec3 p, vec3 a, vec3 b, float r, float s) { vec3 q = p - a, d = b - a; float h = clamp(dot(q, d) / dot(d, d), 0., 1.); return length(q - d * h) - mix(r, s, h); }
float box(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float melt(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }
vec3 bend(vec3 a, vec3 b, float l, float way) { vec3 d = b - a; float n = min(length(d), l * 1.995); return (a + b) * .5 + normalize(vec3(-d.y, d.x, 0.)) * sqrt(max(0., l * l - n * n * .25)) * way; }
void leg(float p, float z, out vec3 hip, out vec3 knee, out vec3 foot) {
  hip = vec3(0., .93 - bob, z);
  foot = mix(vec3(z * .9, .09, z * 1.15), vec3(sin(p) * .31, .09 + max(0., cos(p)) * .13, z * .8), u_go);
  knee = bend(hip, foot, .435, 1.);
}
void arm(float p, float z, out vec3 sh, out vec3 el, out vec3 ha) {
  sh = vec3(.045, 1.43 - bob, z); ha = mix(vec3(.3, 1.08, z * 1.25), vec3(.2 + sin(p) * .2, 1.07 - bob + abs(sin(p)) * .04, z * 1.15), u_go);
  el = bend(sh, ha, .27, -1.);
}
vec2 near(vec2 a, float d, float m) { return d < a.x ? vec2(d, m) : a; }
vec2 man(vec3 p) {
  vec3 b = p + vec3(0., bob, 0.);
  // Veste : buste, épaules, bas évasé
  float coat = cone(b * vec3(1., 1., .82), vec3(.0, .98, 0.), vec3(.035, 1.36, 0.), .148, .15);
  coat = melt(coat, cone(b, vec3(.04, 1.42, -.12), vec3(.04, 1.42, .12), .075, .075), .1);
  coat = melt(coat, cone(p, armL, elbL, .066, .054), .05); coat = min(coat, cone(p, elbL, handL, .054, .042));
  coat = melt(coat, cone(p, armR, elbR, .066, .054), .05); coat = min(coat, cone(p, elbR, handR, .054, .042));
  coat = melt(coat, cone(b, vec3(.05, 1.47, 0.), vec3(.065, 1.53, 0.), .07, .062), .05);
  coat += (noise(b.xy * 17. + b.z * 9.) - .5) * .014;
  vec2 r = vec2(coat, 1.);
  float legs = min(min(cone(p, hipL, kneeL, .092, .064), cone(p, kneeL, footL, .062, .048)), min(cone(p, hipR, kneeR, .092, .064), cone(p, kneeR, footR, .062, .048)));
  r = near(r, legs + (noise(p.xy * 21. + 4.) - .5) * .009, 2.);
  r = near(r, min(cone(p, footL + vec3(-.03, -.035, 0.), footL + vec3(.135, -.052, 0.), .058, .04), cone(p, footR + vec3(-.03, -.035, 0.), footR + vec3(.135, -.052, 0.), .058, .04)), 3.);
  // Sac à dos, poche, matelas roulé
  float bag = box(b - vec3(-.235, 1.25, 0.), vec3(.105, .24, .145), .07);
  bag = melt(bag, box(b - vec3(-.335, 1.15, 0.), vec3(.05, .11, .11), .045), .03);
  r = near(r, bag, 4.); r = near(r, cone(b, vec3(-.24, 1.555, -.17), vec3(-.24, 1.555, .17), .062, .062), 5.);
  r = near(r, max(abs(coat) - .012, box(b - vec3(.02, 1.32, .115), vec3(.13, .2, .026), .01)), 4.);
  // Tête, capuche rabattue, bonnet
  float head = melt(length((b - vec3(.085, 1.655, 0.)) * vec3(1., .86, 1.12)) - .088, length(b - vec3(.172, 1.645, 0.)) - .014, .03);
  r = near(r, head, 6.);
  r = near(r, max(length((b - vec3(.074, 1.685, 0.)) * vec3(.98, .9, 1.06)) - .104, -(b.y - 1.672 + (b.x - .08) * -.12)), 7.);
  r = near(r, min(length(p - handL), length(p - handR)) - .047, 8.);
  r = near(r, min(cone(p, handL + vec3(0., .07, 0.), vec3(handL.x + mix(.07, sin(u_phase) * .14, u_go), .0, handL.z), .011, .007), cone(p, handR + vec3(0., .07, 0.), vec3(handR.x + mix(.07, -sin(u_phase) * .14, u_go), .0, handR.z), .011, .007)), 9.);
  return r;
}
vec3 cloth(float m) {
  return m < 1.5 ? vec3(.42, .055, .03) : m < 2.5 ? vec3(.045, .052, .066) : m < 3.5 ? vec3(.07, .042, .026) : m < 4.5 ? vec3(.05, .1, .1) : m < 5.5 ? vec3(.2, .2, .17)
    : m < 6.5 ? vec3(.5, .29, .2) : m < 7.5 ? vec3(.055, .07, .1) : m < 8.5 ? vec3(.025) : vec3(.3);
}
void main() {
  bob = abs(sin(u_phase)) * .035 * u_go;
  leg(u_phase, .085, hipL, kneeL, footL); leg(u_phase + 3.1416, -.085, hipR, kneeR, footR);
  arm(u_phase + 3.1416, .2, armL, elbL, handL); arm(u_phase, -.2, armR, elbR, handR);
  // Légèrement tourné vers nous : on voit son volume, pas seulement son profil.
  float k = .42; mat2 turn = mat2(cos(k), -sin(k), sin(k), cos(k));
  vec3 e = vec3((v_uv.x - .5) * 2., v_uv.y * 2. - .04, 1.2), dir = vec3(0., 0., -1.);
  e.xz = turn * e.xz; dir.xz = turn * dir.xz;
  float t = 0., low = 9., at = 0., m = 0.;
  for (int i = 0; i < 56; i++) {
    vec2 h = man(e + dir * t);
    if (h.x < low) { low = h.x; at = t; m = h.y; }
    if (h.x < .0015 || t > 2.4) break;
    t += h.x * .85;
  }
  float a = clamp(1. - low / u_pix, 0., 1.);
  if (a < .01) discard;
  vec3 p = e + dir * at; vec2 s = vec2(.004, 0.); float d = man(p).x;
  vec3 n = normalize(vec3(man(p + s.xyy).x - d, man(p + s.yxy).x - d, man(p + s.yyx).x - d));
  vec3 sun = u_sun; sun.xz = turn * sun.xz;
  float shade = 1., q = .05;
  for (int i = 0; i < 12; i++) { float h = man(p + sun * q).x; shade = min(shade, h * 11. / q); q += clamp(h, .025, .12); }
  float hollow = clamp(man(p + n * .09).x / .09, .25, 1.), lit = max(0., dot(n, sun)) * clamp(shade, 0., 1.);
  vec3 c = cloth(m) * (u_light * lit * 2.1 + u_amb * (.55 + .45 * n.y) * hollow * 1.1 + u_amb * max(0., -n.y) * .35);
  c += u_light * pow(max(0., 1. + dot(n, dir)), 3.) * .035 * hollow;
  c = pow(1. - exp(-c * 1.5), vec3(1. / 2.2));
  o = vec4(c * a, a);
}`;

/** Devant tout : flocons des mois d'hiver, puis le bas de l'image se fond dans la page. */
export const FRONT_FRAG = COMMON + `
in vec2 v_uv; out vec4 o; uniform float u_snow; uniform float u_end; uniform float u_fade; uniform float u_pass;
void main() {
  vec2 px = vec2(v_uv.x, 1. - v_uv.y) * u_res;
  if (u_pass > .5) { o = vec4(1. - smoothstep(u_end - u_fade, u_end, px.y + (fbm(vec2(px.x / 90., 1.)) - .5) * u_fade * .7)); return; }
  float a = 0.;
  for (int i = 0; i < 4; i++) {
    float k = float(i), s = 26. + k * 24.; vec2 q = px / s + vec2(sin(u_time * .3 + k + px.y / 190.) * .5 + u_time * .1, -u_time * (.95 - k * .13)); vec2 g = floor(q);
    float r = hash(g + k * 17.); vec2 f = fract(q) - .25 - .5 * vec2(r, fract(r * 57.));
    a += step(.62, r) * smoothstep(1.2 + k * .55, .3, length(f) * s) * (.4 + k * .13);
  }
  o = vec4(min(1., a) * u_snow);
}`;
