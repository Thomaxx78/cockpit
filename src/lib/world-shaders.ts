/* Shaders du paysage (voir world.ts). Le terrain est calculé une fois dans des textures (relief, ombres),
   puis chaque image ne fait que l'éclairer : le coût au repos reste faible. */

/** Projection simple : la caméra regarde toujours droit devant, `u_yh` est l'horizon en pixels. */
const COMMON = `#version 300 es
precision highp float;
uniform vec2 u_res; uniform vec3 u_cam; uniform float u_f; uniform float u_yh; uniform float u_half; uniform float u_time;
const float ZF = 1.8, ZL = 52., PW = 2.4;
float zOf(float v) { return ZF - ZL * pow(v, PW); }
float vOf(float z) { return pow(max(0., (ZF - z) / ZL), 1. / PW); }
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
float ridged(vec2 p) {
  float s = 0., a = .5, w = 1.;
  for (int i = 0; i < 7; i++) { float n = 1. - abs(2. * noise(p) - 1.); n *= n; s += a * n * w; w = clamp(n * 1.6, 0., 1.); p = R * p * 2.07; a *= .5; }
  return s;
}
`;

export const QUAD = `#version 300 es
in vec2 a_uv; out vec2 v_uv; void main() { v_uv = a_uv; gl_Position = vec4(a_uv * 2. - 1., 0., 1.); }`;

/** Relief : normale (xyz) et altitude (w). Un sommet par jour en z = 0, les chaînes lointaines derrière. */
export const BAKE = COMMON + `
in vec2 v_uv; out vec4 o;
uniform float u_day[31]; uniform int u_n; uniform float u_wide;
float land(vec2 p) {
  float d = 0., near = 1.;
  if (p.y > -4.) for (int i = 0; i < u_n; i++) {
    float H = u_day[i], k = float(i), r = (.3 + H * 1.05) * u_wide;
    vec2 q = p - vec2(((k + .5) / float(u_n) * 2. - 1.) * u_half * .97, 0.);
    float l = length(q * vec2(1., .8)) / r;
    if (l > 1.4) continue;
    l *= 1. + .17 * cos(atan(q.y, q.x) * (4. + mod(k, 3.)) + k * 1.7 + l * 2.2);
    float v = H * pow(max(0., 1. - l), 1.2);
    if (v > d) { d = v; near = l; }
  }
  d *= 1. + (ridged(p * 2.3 + 7.) - .42) * 1.1 * smoothstep(0., .3, near);
  d *= smoothstep(1.15, .35, p.y);
  float shore = smoothstep(1., .3, p.y + (noise(vec2(p.x * 1.4, 3.)) - .5) * .55);
  float roll = .03 + .17 * fbm(p * 1.5) + .1 * ridged(p * 1.1);
  float h = mix(-.3, roll, shore) + d;
  h += smoothstep(-2.4, -8., p.y) * 1.35 * pow(ridged(p * .27 + 3.1), 1.25);
  h += smoothstep(-12., -30., p.y) * 3.7 * pow(ridged(p * .1 + 11.7), 1.5);
  return h;
}
void main() {
  float z = zOf(v_uv.y); vec2 p = vec2((v_uv.x * 2. - 1.) * hw(z), z);
  float e = .012 + max(0., -z) * .0035, h = land(p);
  vec3 n = normalize(vec3(h - land(p + vec2(e, 0.)), e, h - land(p + vec2(0., e))));
  o = vec4(n, h);
}`;

/** Ombres portées du soleil et creux des vallées. */
export const SHADE = COMMON + `
in vec2 v_uv; out vec4 o; uniform sampler2D u_land; uniform vec3 u_sun;
void main() {
  float z = zOf(v_uv.y); vec2 p = vec2((v_uv.x * 2. - 1.) * hw(z), z);
  float h = texture(u_land, v_uv).w, lit = 1., t = .03 + max(0., -z) * .008, avg = 0.;
  for (int i = 0; i < 30; i++) {
    vec3 q = vec3(p.x, h, p.y) + u_sun * t; vec2 uv = toUv(q.xz);
    if (uv.x < 0. || uv.x > 1. || q.z > ZF) break;
    lit = min(lit, .5 + (q.y - texture(u_land, uv).w) * 7. / (t + .12)); t *= 1.17;
  }
  float r = .16 + max(0., -z) * .03;
  for (int i = 0; i < 8; i++) { float a = float(i) * .785; avg += texture(u_land, toUv(p + vec2(cos(a), sin(a)) * r)).w; }
  o = vec4(clamp(lit, 0., 1.), clamp(1. - (avg / 8. - h) / r * 1.1, .25, 1.), 0., 1.);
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
uniform float u_line; uniform vec3 u_grass; uniform vec3 u_wood; uniform float u_trail; uniform float u_far;
void main() {
  if (v_p.y < -.02) discard;
  vec4 L = texture(u_land, v_uv); vec3 n = normalize(L.xyz); vec2 S = texture(u_shade, v_uv).xy;
  float h = v_p.y, d = u_cam.z - v_p.z, far = smoothstep(1.5, 9., -v_p.z);
  vec2 g = vec2(v_p.x + v_p.z * .35, v_p.z * .8 - h * 1.2); float fine = noise(g * 34.), mid = noise(g * 6.); // suit la pente : pas de coulures
  // Roche, prairie, forêt, neige : la limite de la neige suit la saison du mois affiché.
  vec3 c = mix(vec3(.2, .195, .2), vec3(.36, .335, .32), noise(vec2(h * 15. + mid * 2., v_p.x * .7))) * (.82 + .36 * fine);
  float line = u_line + far * u_far, soft = smoothstep(.45, .72, n.y);
  c = mix(c, u_grass * (.75 + .5 * mid), soft * smoothstep(line + .15, line - .35, h));
  float tree = smoothstep(.5 + far * 1.1, .2 + far * .7, h + (mid - .5) * .25) * smoothstep(.4, .5, fbm(v_p.xz * 2.1 + 5.) + (fine - .5) * .06) * smoothstep(.3, .5, n.y) * smoothstep(.02, .07, h);
  c = mix(c, u_wood * (.45 + 1.1 * fine), tree * .9);
  float snow = smoothstep(line - .16, line + .16, h + (mid - .5) * .4) * smoothstep(.27, .5, n.y + (fine - .5) * .07);
  c = mix(c, vec3(.74, .79, .88) * (.86 + .2 * mid), snow * (1. - tree * .62));
  c = mix(c, vec3(.3, .29, .27), smoothstep(.05, .0, h) * .7);
  float lit = pow(max(0., dot(n, u_sun)), 1.35) * S.x;
  c *= u_light * lit * 1.25 + u_amb * (.4 + .6 * n.y) * S.y * .62;
  c = pow(c / (c + .62) * 1.42, vec3(1. / 2.2));
  // Sentier parcouru, du début du mois à aujourd'hui
  float w = v_p.z - .2 - .05 * sin(v_p.x * 5.), dash = smoothstep(.12, .2, abs(fract(v_p.x * 7.) - .5)); w = abs(w) / max(fwidth(w), .0012);
  c = mix(c, vec3(.9, .16, .08), smoothstep(1.7, .9, w) * dash * step(v_p.x, u_trail) * step(.03, h));
  // L'air : les lointains prennent la couleur de l'horizon, la brume dort dans les vallées
  float air = 1. - exp(-max(0., d - 11.) * .047);
  float mist = exp(-max(0., h) * 2.3) * smoothstep(12., 17., d) * (.5 + .6 * fbm(vec2(v_p.x * .5 + u_time * .04, v_p.z * .4)));
  c = mix(c, u_haze, clamp(air * .8 + mist * .6, 0., .95));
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

/** Éléments debout : randonneur (kind 0) et nuages des jours en retard (kind 1). */
export const STAND_VERT = COMMON + `
in vec2 a_uv; out vec2 v_uv; out vec2 v_q; uniform sampler2D u_land; uniform vec4 u_at; uniform vec2 u_size; uniform float u_flip;
void main() {
  float y = u_at.y < -.5 ? texture(u_land, toUv(u_at.xz)).w : u_at.y;
  v_uv = a_uv; v_q = vec2(u_at.x, 0.); gl_Position = view(vec3(u_at.x + (a_uv.x - .5) * u_size.x, (y + a_uv.y * u_size.y) * u_flip, u_at.z));
}`;
export const STAND_FRAG = COMMON + `
in vec2 v_uv; in vec2 v_q; out vec4 o; uniform sampler2D u_sprite; uniform float u_kind; uniform float u_frame; uniform vec3 u_haze; uniform float u_night;
void main() {
  if (u_kind < .5) { float a = texture(u_sprite, vec2((v_uv.x + u_frame) / 8., 1. - v_uv.y)).a; o = vec4(vec3(.93, .2, .1) * a, a); return; }
  vec2 p = v_uv * 2. - 1.; float n = fbm(v_uv * vec2(4.5, 3.) + v_q * 3. + vec2(u_time * .06, 0.));
  float a = smoothstep(.12, .62, (1. - dot(p * vec2(1., 1.15), p * vec2(1., 1.15))) * (.35 + n * 1.25) - .14) * .93;
  vec3 c = mix(vec3(.23, .27, .34), mix(vec3(.72, .77, .84), u_haze, .3), smoothstep(-.5, .75, p.y + (n - .5) * 1.7)) * mix(1., .5, u_night);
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
