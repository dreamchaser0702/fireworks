import * as THREE from 'three';

// Immutable world-space GPU VFX performances driven purely by uPhase.
// Zero per-frame CPU particle updates, zero Moon cutout forcefields:
// fireworks & volumetric smoke pass naturally IN FRONT OF the distant Moon.
export function createSkyPerformance({
  repertoire, theme: _theme, mainScene, fgScene, uniforms, noise, moon,
  positionAt, lookAt, fovAt
}) {
  // All 4 flagship spectacles (七彩祥云, 蓝色流星雨, 生命之树, 千轮百花) stay 100% faithful
  // to the main-link showcase colors across all ?theme=01..20 links; regular sky fireworks keep 60-25-15 theming.
  const theme = null;
  const phase = { value: 0 };
  const layers = [], soundCues = [];
  const TAU = 2 * Math.PI;
  let seed = 94721;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const between = (a, b) => a + (b - a) * rand();
  const pick = a => a[Math.floor(rand() * a.length)];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const scaleV = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const mix = (a, b, k) => [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k
  ];
  const color = hex => new THREE.Color(hex).toArray();

  const classicGold = color('#ffcf62');
  const classicWarmGold = color('#ffe394');
  const classicSilver = color('#eef6ff');
  const gold = theme ? mix(theme.main, classicGold, 0.32) : color('#ffad39');
  const light = theme ? mix(theme.soft, classicWarmGold, 0.38) : color('#ffe59e');
  const ice = theme ? (theme.adj1Soft ?? theme.lightEdge) : color('#4cd6ff');
  const diamond = classicSilver;
  // 60-25-15 Thousand Blossoms jewel palette: 60% Theme Main | 25% Adjacent Harmonies | 15% Champagne Gold & Titanium Silver
  const gems = theme
    ? [
        theme.main, theme.main, theme.soft, theme.lightEdge, theme.main, theme.soft,
        theme.adj1 ?? theme.lightEdge, theme.adj2 ?? theme.soft, theme.adj1Soft ?? theme.lightEdge,
        classicGold, classicSilver
      ]
    : ['#ff577e', '#ffb765', '#82deff', '#ff96cf', '#b788ff', '#ff3757', '#79ffde'].map(color);

  const common = {
    uPhase: phase,
    uResH: uniforms.uResH,
    uAspect: uniforms.uAspect,
    uDpr: uniforms.uDpr,
    uMoon: { value: moon },
    uTip: { value: new THREE.Vector3(...diamond) }
  };

  const additive = {
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    toneMapped: false
  };

  function layer(object, start, end, front = false, renderOrder = null) {
    object.frustumCulled = false;
    object.visible = false;
    object.renderOrder = renderOrder ?? (front ? 7 : 3);
    (front ? fgScene : mainScene).add(object);
    layers.push({ object, start, end });
    return object;
  }

  function stageBasis(t, depth) {
    const origin = positionAt(t);
    const fwd = lookAt(t).sub(origin).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
    const halfH = depth * Math.tan(fovAt(t) * Math.PI / 360);
    const halfW = halfH * (16 / 9);
    const center = origin.clone().addScaledVector(fwd, depth);
    return { origin, center, fwd, right, up, halfH, halfW };
  }

  function onStage(t, depth, x, y) {
    const b = stageBasis(t, depth);
    return b.center
      .addScaledVector(b.right, x * b.halfW)
      .addScaledVector(b.up, y * b.halfH)
      .toArray();
  }

  // Analytical drag + gravity + crosswind sampler matching GPU strip shaders exactly.
  function sampleBallistic(a, v, [drag, g, wind], t) {
    const f = -Math.expm1(-drag * t) / drag;
    return [
      a[0] + v[0] * f + wind * (t - f),
      a[1] + v[1] * f - g * (t - f) / drag,
      a[2] + v[2] * f
    ];
  }

  // =========================================================================
  // 1. GPU CURVED STRIP & SPARK BATCH ENGINE (ZERO MOON CUTOUT!)
  // =========================================================================
  function batch(start, end, front = false, drift = [0, 0, 0], fadeOut = 0.65, flight = false, renderOrder = null, floorY = -999) {
    const lines = [], dots = [];
    function arc(a, b, bow, t, travel, life, tail, width, rgb, power = 1) {
      lines.push(...a, ...b, ...bow, t, travel, life, tail, ...rgb, width, power, rand());
    }
    function spark(a, b, t, life, size, rgb, power = 1) {
      dots.push(...a, ...b, t, life, size, rand(), ...rgb, power);
    }
    function mount(data, stride, fields, isLine) {
      if (!data.length) return;
      const geo = isLine ? new THREE.InstancedBufferGeometry() : new THREE.BufferGeometry();
      if (isLine) {
        const plane = new THREE.PlaneGeometry(1, 1, 16, 1);
        geo.index = plane.index;
        geo.setAttribute('position', plane.attributes.position);
        geo.setAttribute('uv', plane.attributes.uv);
        geo.instanceCount = data.length / stride;
      }
      const Buffer = isLine ? THREE.InstancedInterleavedBuffer : THREE.InterleavedBuffer;
      const stream = new Buffer(new Float32Array(data), stride);
      let offset = 0;
      for (const [key, size] of Object.entries(fields)) {
        geo.setAttribute(key, new THREE.InterleavedBufferAttribute(stream, size, offset));
        offset += size;
      }
      const mat = new THREE.ShaderMaterial({
        ...additive,
        depthTest: !front,
        defines: { STRIP: isLine ? 1 : 0, FRONT: front ? 1 : 0, FLIGHT: flight ? 1 : 0 },
        uniforms: {
          ...common,
          uWindow: { value: new THREE.Vector3(start, end, fadeOut) },
          uDrift: { value: new THREE.Vector3(...drift) },
          uFloorY: { value: floorY }
        },
        vertexShader: `
          uniform float uPhase, uResH, uAspect, uFloorY;
          uniform vec3 uWindow, uDrift;
          attribute vec3 finish;
          attribute vec4 timing, ink;
          #if STRIP
            attribute vec3 origin, bow;
            attribute vec2 detail;
          #endif
          varying vec4 vLight;
          #if FLIGHT && STRIP
            varying float vBranch;
          #endif
          varying vec3 vData;
          void main() {
            float age = uPhase - timing.x;
            #if STRIP
              float life = timing.z;
            #else
              float life = timing.y;
            #endif
            if (age <= 0.0 || age >= life) {
              gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
              gl_PointSize = 1.0;
              return;
            }
            float p = age / life;
            float alpha = smoothstep(0.0, 0.08, age) * (1.0 - smoothstep(0.58, 1.0, p));
            alpha *= 1.0 - smoothstep(uWindow.y - uWindow.z, uWindow.y, uPhase);
            vec3 translation = uDrift * (uPhase - uWindow.x);
            #if STRIP
              #if FLIGHT
                vBranch = timing.z > 6.0 && timing.w > 3.0 ? 1.0 : 0.0;
                float head = min(age, timing.y);
                if (vBranch > 0.5 && age > 2.5) {
                  float span = timing.y - 2.5;
                  head = 2.5 + span * (1.0 - exp(-(age - 2.5) / span));
                }
                float s = mix(max(0.0, head - timing.w), head, uv.x);
                float decay = exp(-bow.x * s);
                vec3 terminal = vec3(bow.z, -bow.y / bow.x, 0.0);
                vec3 world = origin + terminal * s + (finish - terminal) * ((1.0 - decay) / bow.x);
                vec3 tangent = terminal + (finish - terminal) * decay;
              #else
                float k = clamp(age / timing.y, 0.0, 1.0);
                float head = k * (2.0 - k);
                float s = mix(max(0.0, head - timing.w), head, uv.x);
                vec3 world = mix(origin, finish, s) + bow * (4.0 * s * (1.0 - s)) + translation;
                vec3 tangent = finish - origin + 4.0 * bow * (1.0 - 2.0 * s);
              #endif
              float seed = detail.y;
            #else
              vec3 world = mix(position, finish, p * p * 0.72 + 0.28 * p) + translation;
              float seed = timing.w;
            #endif
            if (uFloorY > -500.0) alpha *= smoothstep(uFloorY, uFloorY + 14.0, world.y);
            vec4 clip = projectionMatrix * viewMatrix * vec4(world, 1.0);
            float z = clip.w;
            alpha *= smoothstep(2.0, 7.0, z);
            float resolution = clamp(uResH / 900.0, 0.8, 1.8);
            #if STRIP
              vec4 dir = projectionMatrix * viewMatrix * vec4(tangent, 0.0);
              vec2 axis = (dir.xy * z - clip.xy * dir.w) * vec2(uAspect, 1.0);
              vec2 perp = vec2(-axis.y, axis.x) / max(length(axis), 0.0001);
              float width = clamp(ink.w * sqrt(86.0 / max(12.0, z)), 0.52, 1.55);
              float halfWidth = width * (0.48 + 0.52 * uv.x) * resolution * 4.6;
              clip.xy += perp * (uv.y * 2.0 - 1.0) * (2.0 * halfWidth / uResH) * z / vec2(uAspect, 1.0);
              vData = vec3(uv, seed);
              #if FLIGHT
                if (timing.z > 6.0) alpha *= 0.8 + 0.76 * (1.0 - smoothstep(0.22, 0.8, uv.x));
              #endif
              vLight = vec4(ink.rgb, alpha * detail.x);
            #else
              #if FLIGHT
                float twinkle = pow(0.5 + 0.5 * sin(seed * 213.0 + age * (24.0 + 36.0 * seed)), 5.0);
                gl_PointSize = clamp(timing.z * (0.90 + 0.50 * twinkle) * resolution, 1.0, 34.0);
                vLight = vec4(ink.rgb, alpha * ink.w * (timing.z > 18.0 ? 1.0 : (0.24 + 1.25 * twinkle)));
              #else
                float twinkle = pow(0.5 + 0.5 * sin(seed * 236.0 + age * (11.0 + 14.0 * seed)), 5.0);
                gl_PointSize = clamp(timing.z * (0.74 + 0.75 * twinkle) * resolution, 1.0, 20.0);
                vLight = vec4(ink.rgb, alpha * ink.w * (0.20 + 1.55 * twinkle));
              #endif
              vData = vec3(timing.z, 0.0, seed);
            #endif
            gl_Position = clip;
          }
        `,
        fragmentShader: `
          uniform float uPhase, uResH;
          uniform vec3 uTip;
          varying vec4 vLight;
          #if FLIGHT && STRIP
            varying float vBranch;
          #endif
          varying vec3 vData;
          void main() {
            vec3 color = vLight.rgb;
            #if STRIP
              float u = vData.x, y = 2.0 * vData.y - 1.0;
              float edgeZero = smoothstep(1.0, 0.16, abs(y));
              float core = exp(-y * y * 50.0) * edgeZero;
              float glow = exp(-y * y * 5.2) * edgeZero;
              float tip = exp(-pow(24.0 * max(0.0, 1.0 - u), 2.0));
              float twinkle = pow(0.5 + 0.5 * sin(u * 138.0 + vData.z * 56.0 + uPhase * 26.0), 8.0);
              #if FLIGHT
                float grain = 0.62 + 0.38 * sin(u * 421.0 + vData.z * 100.0 + uPhase * 14.0);
                float energy = (0.44 + twinkle * 0.52) * (0.48 + 0.52 * grain) * smoothstep(0.0, 0.72, u)
                  + 1.12 * exp(-pow(50.0 * max(0.0, 1.0 - u), 2.0));
                energy += vBranch * (0.064 + 0.065 * grain) * (1.0 - smoothstep(0.02, 0.48, u));
              #else
                float energy = (0.56 + twinkle * 0.82) * smoothstep(0.0, 0.78, u) + 1.65 * tip;
              #endif
              color = mix(color, uTip, 0.34 * tip + 0.12 * twinkle);
              float a = (core + 0.16 * glow) * energy;
            #else
              vec2 d = gl_PointCoord * 2.0 - 1.0;
              float r2 = dot(d, d);
              if (r2 >= 1.0) discard;
              float edgeZero = pow(max(0.0, 1.0 - sqrt(r2)), 4.6);
              float a = (exp(-18.0 * r2) + 0.18 * exp(-4.8 * r2)) * edgeZero;
            #endif
            float e = a * vLight.a;
            #if FRONT && FLIGHT
              float yScreen = gl_FragCoord.y / uResH;
              if (yScreen >= 0.12) discard;
              e *= smoothstep(0.025, 0.12, yScreen);
            #endif
            if (e < 0.002) discard;
            #if FRONT
              vec3 glowColor = pow(max(color, vec3(0.0)), vec3(0.50));
              gl_FragColor = vec4(glowColor * (1.0 - exp(-e * 1.75)), 1.0);
            #else
              vec3 radiance = color * e * 1.55;
              #if FLIGHT && !STRIP
                if (vData.x < 18.0) {
                  float luma = dot(radiance, vec3(0.299, 0.587, 0.114));
                  radiance *= min(1.0, 0.48 / max(0.001, luma));
                }
              #endif
              gl_FragColor = vec4(radiance, 1.0);
            #endif
          }
        `
      });
      const Shape = isLine ? THREE.Mesh : THREE.Points;
      layer(new Shape(geo, mat), start, end, front, renderOrder);
    }
    function finish() {
      mount(lines, 19, { origin: 3, finish: 3, bow: 3, timing: 4, ink: 4, detail: 2 }, true);
      mount(dots, 14, { position: 3, finish: 3, timing: 4, ink: 4 }, false);
    }
    return { arc, spark, finish };
  }

  const flights = (start, end, fade, front = false, renderOrder = null, floorY = -999) =>
    batch(start, end, front, [0, 0, 0], fade, true, renderOrder, floorY);

  function flower(group, point, t, radius, rgb, count, life, fall = 0) {
    const twist = rand() * TAU;
    for (let j = 0; j < count; j++) {
      const z = 2 * (j + 0.5) / count - 1, a = twist + j * 2.3999632;
      const m = radius * between(0.78, 1.13) * Math.sqrt(1 - z * z);
      const v = [Math.cos(a) * m, Math.sin(a) * m, z * radius * 0.78];
      const tip = add(point, v);
      const col = j % 6 ? rgb : mix(rgb, diamond, 0.36);
      group.arc(point, add(tip, [0, -radius * 0.28, 0]), [0, radius * 0.17, 0], t,
        life * 0.71, life * between(0.81, 1.14), 0.70, 0.90, col, 1.22);
      group.spark(tip, add(tip, [between(-1, 1), -fall - 2 * rand(), 0]), t + 0.32 * life, life, 4.8, col);
    }
    group.spark(point, point, t, 0.45, 13, mix(rgb, diamond, 0.65), 2.2);
  }

  function launch(group, foot, breakAt, t, duration, rgb, width, power, hold = 0) {
    const forces = [0.54, 9.81, 0];
    const f = -Math.expm1(-forces[0] * duration) / forces[0];
    const v = breakAt.map((x, i) => (x - foot[i]) / f);
    v[1] += forces[1] * (duration - f) / (forces[0] * f);
    group.arc(foot, v, forces, t, duration, duration + (hold || 0.33),
      hold ? duration : 0.68, width, rgb, power);
    for (let j = 0; j < 44; j++) {
      const age = duration * rand();
      const p = sampleBallistic(foot, v, forces, age);
      group.spark(p, add(p, [between(-0.9, 0.9), -between(1, 3.6), 0]), t + age,
        between(0.38, 0.97), between(3.1, 6.0), rgb, 0.83);
    }
  }

  function shell(group, point, t, duration, tint, x, opts = {}) {
    const foot = [point[0] - x * 42, -5, point[2] + between(4, 15)];
    launch(group, foot, point, t - duration, duration, mix(light, diamond, 0.32), 1.16, 1.26);
    soundCues.push(
      { t: t - duration, pos: foot, lift: duration },
      { t, pos: point, scale: opts.scale ?? 0.72, light: opts.light ?? tint, intensity: opts.intensity ?? 2.1, decay: opts.decay ?? 0.38 }
    );
    group.spark(point, point, t - 0.03, 0.28, opts.flashSize ?? 28, mix(tint, diamond, 0.65), opts.flashPower ?? 5.2);
    const fragN = opts.frags ?? 36;
    for (let j = 0; j < fragN; j++) {
      const angle = j * 2.399963, speed = between(8, 30);
      const v = [speed * Math.cos(angle), speed * Math.sin(angle), between(-14, 14)];
      const col = j % 4 ? mix(tint, diamond, 0.36) : diamond;
      group.arc(point, v, [2.1, 9.81, 0.7], t, 1, between(0.42, 0.92), 0.17, 0.92, col, 1.15);
    }
  }

  // =========================================================================
  // 2. VOLUMETRIC 3D RAYMARCHED CURL-NOISE SMOKE PLUMES (NormalBlending!)
  //    - True Beer-Lambert transmittance + dual-sample self-shadowing
  //    - Painterly sculpted dark crevices + vivid lit billowing curls
  //    - White-hot internal core flash subsurface scattering (HDR Bloom from within!)
  //    - Physically renders IN FRONT OF Moon: thick cores occlude, edges transmit moonlight!
  // =========================================================================
  function mountVolumetricPlumes(cells, start, end, opts = {}) {
    if (!cells.length) return;
    const plane = new THREE.PlaneGeometry(2, 2);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.attributes.position);

    const aOrigin = [], aDrift = [], aShape = [], aMain = [], aShadow = [], aFlash = [];
    for (const c of cells) {
      aOrigin.push(c.pos[0], c.pos[1], c.pos[2], c.t);
      aDrift.push(c.vel[0], c.vel[1], c.vel[2], c.drag ?? 0.42);
      aShape.push(c.radX, c.radY, c.seed, c.density ?? 1.0);
      aMain.push(c.col[0], c.col[1], c.col[2], c.alpha ?? 0.88);
      aShadow.push(c.shadow[0], c.shadow[1], c.shadow[2], c.life ?? 7.8);
      aFlash.push(c.flashCol[0], c.flashCol[1], c.flashCol[2], c.flashPower ?? 0.0);
    }
    geo.instanceCount = cells.length;
    const attrs = { aOrigin, aDrift, aShape, aMain, aShadow, aFlash };
    for (const [key, data] of Object.entries(attrs)) {
      geo.setAttribute(key, new THREE.InstancedBufferAttribute(new Float32Array(data), 4));
    }

    const fadeOut = opts.fadeOut ?? 2.2;
    const steps = opts.steps ?? 10;
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      depthTest: true,
      side: THREE.FrontSide,
      toneMapped: false,
      uniforms: {
        ...common,
        uNoise: { value: noise },
        uWindow: { value: new THREE.Vector3(start, end, fadeOut) },
        uCurlAmp: { value: opts.curlAmp ?? 0.44 }
      },
      vertexShader: `
        uniform float uPhase;
        attribute vec4 aOrigin, aDrift, aShape, aMain, aShadow, aFlash;
        varying vec2 vQ;
        varying vec4 vMain, vShadow, vFlash;
        varying vec3 vRay;
        varying float vAge, vSeed, vDensity, vGrow;
        void main() {
          float age = uPhase - aOrigin.w;
          float life = aShadow.w;
          if (age <= 0.0 || age >= life) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAge = -1.0;
            return;
          }
          float drag = max(0.08, aDrift.w);
          float travel = (1.0 - exp(-drag * age)) / drag;
          // Outward rolling arch momentum + steady buoyant thermal rise
          vec3 center = aOrigin.xyz + aDrift.xyz * travel + vec3(0.0, 0.55 * age, 0.0);
          float grow = 0.24 + 0.76 * (1.0 - exp(-age * 1.12)) + 0.055 * age;
          // Camera-facing billboard quad sized in world units
          vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 world = center
            + camRight * (position.x * aShape.x * grow)
            + camUp * (position.y * aShape.y * grow);
          vQ = position.xy;
          vRay = world - cameraPosition;
          vMain = aMain;
          vShadow = aShadow;
          vFlash = aFlash;
          vAge = age;
          vSeed = aShape.z;
          vDensity = aShape.w;
          vGrow = grow;
          gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform sampler2D uNoise;
        uniform vec3 uMoon, uWindow;
        uniform float uPhase, uCurlAmp;
        varying vec2 vQ;
        varying vec4 vMain, vShadow, vFlash;
        varying vec3 vRay;
        varying float vAge, vSeed, vDensity, vGrow;

        // 3D sculpted cauliflower billowing density warped by strong rolling curl noise
        float samplePlumeDensity(vec3 p, float seed, float age, out float curlBias) {
          float r2 = dot(p, p);
          if (r2 >= 1.0) { curlBias = 0.0; return 0.0; }
          float spin = seed * 6.2831 + age * (0.16 + 0.09 * sin(seed * 19.0));
          float cs = cos(spin), sn = sin(spin);
          vec2 rp = mat2(cs, -sn, sn, cs) * p.xy;
          vec2 flow = vec2(0.028 * sin(seed * 11.3), -0.048) * age;
          // Two orthogonal periodic noise projections synthesize thick 3D fluid curl billows
          vec2 uvA = rp * 0.48 + vec2(seed * 3.71, seed * 1.93) + flow + vec2(p.z * 0.24, -p.z * 0.19);
          vec2 uvB = vec2(rp.x + p.z * 0.58, rp.y - p.z * 0.50) * 0.86 + vec2(seed * 5.17, -seed * 2.41) + flow * 1.42;
          vec3 nA = texture2D(uNoise, uvA).rgb;
          vec3 nB = texture2D(uNoise, uvB).rgb;
          vec3 curl = vec3(nA.g - 0.5, nB.r - 0.5, nA.b - 0.5) * uCurlAmp;
          vec3 wp = p + curl * (0.64 + 0.45 * min(1.0, age * 0.50));
          float wr2 = dot(wp, wp);
          // Crisp carved cumulus ridges + curling smoke tendrils (thick oil-painting relief, ZERO blurry circles!)
          vec2 uvC = wp.xy * 0.72 + vec2(wp.z * 0.42, -wp.z * 0.35) + vec2(seed * 2.13, seed * 4.77) + flow * 0.96;
          vec3 cLo = texture2D(uNoise, uvC).rgb;
          vec3 cHi = texture2D(uNoise, uvC * 2.45 + vec2(0.24, -0.36) * age * 0.18).rgb;
          vec3 cFine = texture2D(uNoise, uvC * 4.6 - vec2(0.18, 0.22) * age * 0.22).rgb;
          float ridge1 = 1.0 - abs(cHi.g * 2.0 - 1.0);
          float ridge2 = 1.0 - abs(cFine.r * 2.0 - 1.0);
          float billow = dot(cLo, vec3(0.46, 0.34, 0.20)) * 0.50 + ridge1 * ridge1 * 0.30 + ridge2 * 0.20;
          curlBias = clamp(cLo.r * 0.45 + ridge1 * 0.35 + ridge2 * 0.20, 0.0, 1.0);
          float envelope = 1.0 - smoothstep(0.12, 0.98, wr2);
          float raw = (billow - 0.33) * 1.98 * envelope;
          return pow(max(0.0, raw), 1.62) * vDensity;
        }

        void main() {
          float r2 = dot(vQ, vQ);
          if (r2 >= 1.0 || vAge <= 0.0) discard;

          float life = vShadow.w;
          float envIn = smoothstep(0.0, 0.28, vAge);
          float envOut = (1.0 - smoothstep(life * 0.66, life, vAge))
                       * (1.0 - smoothstep(uWindow.y - uWindow.z, uWindow.y, uPhase));
          float lifeMask = envIn * envOut;
          if (lifeMask < 0.004) discard;

          float halfZ = sqrt(max(0.0, 1.0 - r2));
          float marchLen = 2.0 * halfZ;
          const int STEPS = ${steps};
          float stepLen = marchLen / float(STEPS);
          float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

          vec3 viewDir = normalize(vRay);
          float moonAlign = max(0.0, dot(viewDir, uMoon));
          // True lunar subsurface transmission: when thick smoke drifts IN FRONT OF the Moon, moonlight shines mistily through!
          float moonDiscTrans = pow(moonAlign, 110.0) * 0.58 + pow(moonAlign, 24.0) * 0.20;

          // Multi-wave sustained internal incandescent core flashes across age 0..5.2s (lights dense smoke hearts white-hot from within!)
          float fWave1 = exp(-vAge * 1.15) * (0.72 + 0.28 * sin(vAge * 17.0 + vSeed * 43.0));
          float fWave2 = 0.62 * exp(-pow((vAge - 2.1 - 0.9 * fract(vSeed * 7.3)) * 1.65, 2.0));
          float fWave3 = 0.54 * exp(-pow((vAge - 3.9 - 1.1 * fract(vSeed * 13.1)) * 1.45, 2.0));
          float internalFlash = vFlash.w * (fWave1 + fWave2 + fWave3);

          // Strong directional key light carving bold oil-painting light/shadow relief across every billowing crest
          vec3 topLightDir = normalize(vec3(-0.24 + 0.28 * sin(vSeed * 7.0), 0.84, 0.44));

          float T = 1.0;
          vec3 accum = vec3(0.0);
          float sigma = 4.15 * vMain.a;

          for (int i = 0; i < STEPS; i++) {
            float z = -halfZ + (float(i) + jitter) * stepLen;
            vec3 p = vec3(vQ, z);
            float curlBias;
            float d = samplePlumeDensity(p, vSeed, vAge, curlBias);
            if (d > 0.003) {
              // Deep self-shadowed crevices + crisp Beer-Powder backlit fold edges
              float dummy;
              float dOccTop = samplePlumeDensity(p + topLightDir * 0.30, vSeed, vAge, dummy);
              float topShade = exp(-dOccTop * 4.8);
              float powder = 1.0 - exp(-d * 4.2);

              // Compact white-hot incandescent core inside cloud heart
              vec3 coreP = p - vec3(0.10 * sin(vSeed * 13.0), -0.08, 0.06);
              float coreFalloff = exp(-dot(coreP, coreP) * 7.8);
              float dOccCore = samplePlumeDensity(p * 0.58, vSeed, vAge, dummy);
              float subSurface = exp(-dOccCore * 1.55) * (0.38 + 0.62 * (1.0 - d));

              // Strictly BELOW 0.48 Bloom threshold on colored smoke body -> deep dark shadow folds vs rich vivid painterly crests!
              float lit = clamp(0.08 + 0.80 * topShade * (0.42 + 0.58 * powder) + 0.24 * curlBias + 0.14 * max(0.0, p.y), 0.0, 1.0);
              vec3 pigment = mix(vShadow.rgb, vMain.rgb, smoothstep(0.18, 0.88, lit));
              vec3 scattered = min(pigment * (0.12 + 0.32 * lit), vec3(0.42));

              // Compact localized white-gold core burst (triggers crisp Bloom strictly inside cloud heart, NEVER screen whiteout!)
              scattered += vFlash.rgb * min(internalFlash * coreFalloff * subSurface, 0.85) * (0.46 + 0.44 * T);
              // Semi-transparent cool moonlight shining gently through the smoke veil in front of the Moon
              scattered += vec3(0.62, 0.76, 0.98) * moonDiscTrans * (0.28 + 0.72 * (1.0 - d));
              scattered = min(scattered, vec3(0.92));

              float stepAlpha = 1.0 - exp(-d * sigma * stepLen * lifeMask);
              accum += T * scattered * stepAlpha;
              T *= (1.0 - stepAlpha);
              if (T < 0.06) break;
            }
          }

          // Cap max alpha at 0.86 so thick smoke naturally occludes the Moon while still transmitting a soft misty lunar glow!
          float alpha = clamp((1.0 - T) * lifeMask, 0.0, 0.86);
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(accum / max(0.005, alpha), alpha);
        }
      `
    });
    const mesh = new THREE.Mesh(geo, mat);
    layer(mesh, start, end, false, opts.renderOrder ?? 2);
    return mesh;
  }

  // =========================================================================
  // 2B. GPU PARABOLIC INTERLOCKING RAINBOW SMOKE-COMET PLUME ARCH (七彩祥云)
  //     - 50+ curved ballistic smoke-comet brushstroke arcs (ZERO round cotton balls!)
  //     - Animated 2-octave Curl-Noise feathery tendrils + sculpted dark shadow crevices
  //     - REAL 3D multi-point internal white-hot burst illumination across neighboring plumes!
  //     - Strictly below 0.48 Bloom on colored smoke body -> HDR Bloom ONLY on glowing flash hearts
  //     - NormalBlending at renderOrder=2 -> naturally occludes & softly transmits moonlight!
  // =========================================================================
  function mountRainbowPlumeRibbons(plumes, flashLights, start, end, opts = {}) {
    if (!plumes.length) return;
    const plane = new THREE.PlaneGeometry(1, 1, 28, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.attributes.position);
    geo.setAttribute('uv', plane.attributes.uv);

    const aOrigin = [], aVel = [], aForce = [], aTiming = [], aCol = [], aShadow = [];
    for (const p of plumes) {
      aOrigin.push(p.origin[0], p.origin[1], p.origin[2]);
      aVel.push(p.vel[0], p.vel[1], p.vel[2]);
      aForce.push(p.forces[0], p.forces[1], p.forces[2]);
      aTiming.push(p.t, p.travel, p.life, p.tail ?? p.travel);
      aCol.push(p.col[0], p.col[1], p.col[2], p.width);
      aShadow.push(p.shadow[0], p.shadow[1], p.shadow[2], p.seed);
    }
    geo.instanceCount = plumes.length;
    geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(new Float32Array(aOrigin), 3));
    geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(new Float32Array(aVel), 3));
    geo.setAttribute('aForce', new THREE.InstancedBufferAttribute(new Float32Array(aForce), 3));
    geo.setAttribute('aTiming', new THREE.InstancedBufferAttribute(new Float32Array(aTiming), 4));
    geo.setAttribute('aCol', new THREE.InstancedBufferAttribute(new Float32Array(aCol), 4));
    geo.setAttribute('aShadow', new THREE.InstancedBufferAttribute(new Float32Array(aShadow), 4));

    const MAX_FLASH = 10;
    const flashPosArr = [];
    const flashDataArr = [];
    for (let i = 0; i < MAX_FLASH; i++) {
      const f = flashLights[i];
      if (f) {
        flashPosArr.push(new THREE.Vector4(f.pos[0], f.pos[1], f.pos[2], f.radius));
        flashDataArr.push(new THREE.Vector4(f.t, f.duration, f.power, f.seed));
      } else {
        flashPosArr.push(new THREE.Vector4(0, -9999, 0, 1));
        flashDataArr.push(new THREE.Vector4(999, 0.1, 0, 0));
      }
    }

    const fadeOut = opts.fadeOut ?? 2.2;
    const floorY = opts.floorY ?? 15.0;
    const flashTint = opts.flashTint ?? [1.0, 0.96, 0.90];
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        ...common,
        uNoise: { value: noise },
        uWindow: { value: new THREE.Vector3(start, end, fadeOut) },
        uFloorY: { value: floorY },
        uFlashPos: { value: flashPosArr },
        uFlashData: { value: flashDataArr },
        uFlashTint: { value: new THREE.Vector3(...flashTint) }
      },
      vertexShader: `
        uniform float uPhase, uResH, uAspect, uFloorY;
        uniform vec3 uWindow;
        attribute vec3 aOrigin, aVel, aForce;
        attribute vec4 aTiming, aCol, aShadow;
        varying vec2 vUv;
        varying vec3 vMain, vShadow, vWorld, vRay;
        varying float vAlpha, vSeed, vAge;
        void main() {
          float age = uPhase - aTiming.x;
          float life = aTiming.z;
          if (age <= 0.0 || age >= life) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            return;
          }
          float travel = aTiming.y;
          float head = min(age, travel);
          float linger = max(0.0, age - travel);
          // Smooth parabolic plume growth then graceful slow buoyant drift
          float s = mix(max(0.0, head - aTiming.w), head, uv.x);
          float drag = max(0.15, aForce.x);
          float decay = exp(-drag * s);
          vec3 terminal = vec3(aForce.z, -aForce.y / drag, 0.0);
          vec3 world = aOrigin + terminal * s + (aVel - terminal) * ((1.0 - decay) / drag);
          // Gentle post-bloom billowing drift & organic fluid curl sway
          float sway = sin(uv.x * 4.2 + aShadow.w * 37.0 + uPhase * 0.72);
          world += vec3(aForce.z * 0.35 + sway * 1.15 * uv.x, 0.78, cos(uv.x * 3.1 + aShadow.w * 19.0) * 0.7) * linger;
          vec3 tangent = terminal + (aVel - terminal) * decay;

          vec4 clip = projectionMatrix * viewMatrix * vec4(world, 1.0);
          float z = clip.w;
          vec4 dir = projectionMatrix * viewMatrix * vec4(tangent, 0.0);
          vec2 axis = (dir.xy * z - clip.xy * dir.w) * vec2(uAspect, 1.0);
          vec2 perp = vec2(-axis.y, axis.x) / max(length(axis), 0.0001);

          // Silky organic birth growth proportional to plume extension (ZERO stubby wedge at t=12.0s!)
          float ext = clamp(age / max(0.35, travel * 0.68), 0.0, 1.0);
          float grow = 0.06 + 0.94 * (ext * ext * (3.0 - 2.0 * ext));
          float swell = 1.0 + 0.18 * min(4.2, linger);
          float profile = (0.38 + 0.86 * pow(uv.x, 0.48)) * (1.0 - 0.18 * pow(uv.x, 4.0));
          float resolution = clamp(uResH / 900.0, 0.78, 1.8);
          float pxHalf = aCol.w * profile * grow * swell * clamp(202.0 / max(45.0, z), 0.62, 1.80) * resolution;
          clip.xy += perp * (uv.y * 2.0 - 1.0) * (2.0 * pxHalf / uResH) * z / vec2(uAspect, 1.0);

          float p = age / life;
          float env = smoothstep(0.0, 0.18, age) * (1.0 - smoothstep(0.62, 1.0, p));
          env *= 1.0 - smoothstep(uWindow.y - uWindow.z, uWindow.y, uPhase);
          env *= smoothstep(uFloorY, uFloorY + 14.0, world.y);
          env *= smoothstep(10.0, 30.0, z);

          vUv = uv;
          vMain = aCol.rgb;
          vShadow = aShadow.rgb;
          vWorld = world;
          vRay = world - cameraPosition;
          vAlpha = env;
          vSeed = aShadow.w;
          vAge = age;
          gl_Position = clip;
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform sampler2D uNoise;
        uniform vec3 uMoon, uFlashTint;
        uniform vec4 uFlashPos[10];
        uniform vec4 uFlashData[10];
        uniform float uPhase;
        varying vec2 vUv;
        varying vec3 vMain, vShadow, vWorld, vRay;
        varying float vAlpha, vSeed, vAge;
        void main() {
          if (vAlpha < 0.004) discard;
          float u = vUv.x;
          float y = vUv.y * 2.0 - 1.0;

          // 2-octave animated Curl-Noise feathery brushstroke smoke tendrils (ZERO round circles, ZERO smooth plastic tubes!)
          vec2 flow = vec2(-0.14 * uPhase, 0.06 * sin(vSeed * 19.0 + uPhase * 0.45));
          vec2 nUv1 = vec2(u * 2.35 + vSeed * 4.71, y * 0.68 + vSeed * 2.93) + flow;
          vec2 nUv2 = vec2(u * 5.20 - vSeed * 3.17, y * 1.48 + vSeed * 5.11) + flow * 1.55;
          vec3 n1 = texture2D(uNoise, nUv1).rgb;
          vec3 n2 = texture2D(uNoise, nUv2).rgb;
          vec2 curl = (n1.rg - 0.5) * 0.72 + (n2.gb - 0.5) * 0.36;

          // Longitudinal wispy streak strands stretching along the curving smoke-comet flow
          float wy = y + curl.y * (0.44 + 0.34 * u);
          float across = abs(wy);
          if (across >= 1.0) discard;

          float ridge = 1.0 - abs(n2.r * 2.0 - 1.0);
          float strand = 0.52 + 0.48 * n1.b;
          float bodyProfile = pow(max(0.0, 1.0 - across * across), 1.24);
          float billow = clamp(0.56 + 0.58 * n1.r + 0.38 * ridge * ridge + 0.26 * strand - 0.34 * across, 0.0, 1.62);
          // Silky feathery launch tail & velvety billowing head (ZERO hard polygon crease on tight bends!)
          float lenMask = smoothstep(0.0, 0.26, u) * smoothstep(1.0, 0.76, u);
          float density = clamp(bodyProfile * billow * lenMask * 1.24, 0.0, 1.35);
          if (density < 0.015) discard;

          // Bold painterly 3D cumulus relief: dark shadowed undersides vs vivid richly lit colored crests!
          float foldGrad = clamp(0.50 + 0.48 * (n1.r - n1.g) + 0.28 * (n2.g - 0.5) + 0.32 * (-y * 0.5 + 0.5), 0.0, 1.0);
          float crestLit = clamp(0.18 + 0.82 * foldGrad * (0.48 + 0.52 * ridge) + 0.16 * u, 0.0, 1.0);
          // Vivid opaque oil-painting smoke luminance kept safely below 0.48 Bloom threshold -> ZERO pastel washout!
          vec3 pigment = mix(vShadow, vMain, smoothstep(0.12, 0.82, crestLit));
          vec3 litCol = pigment * (0.20 + 0.44 * crestLit);
          float bodyLuma = dot(litCol, vec3(0.299, 0.587, 0.114));
          if (bodyLuma > 0.38) litCol *= 0.38 / bodyLuma;
          litCol = min(litCol, vec3(0.445));

          // REAL 3D multi-point localized internal incandescent burst pockets (tight radius -> crisp glowing hearts, ZERO whiteout!)
          float internalLight = 0.0;
          for (int i = 0; i < 10; i++) {
            float fAge = uPhase - uFlashData[i].x;
            float fDur = uFlashData[i].y;
            if (fAge > 0.0 && fAge < fDur) {
              float s = uFlashData[i].w;
              float w1 = exp(-fAge * 1.15) * (0.76 + 0.24 * sin(fAge * 19.0 + s * 37.0));
              float w2 = 0.62 * exp(-pow((fAge - 1.35 - 1.65 * fract(s * 7.1)) * 1.65, 2.0));
              float w3 = 0.54 * exp(-pow((fAge - 3.35 - 1.85 * fract(s * 13.7)) * 1.55, 2.0));
              float pulse = (w1 + w2 + w3) * smoothstep(0.0, 0.08, fAge) * (1.0 - smoothstep(fDur * 0.70, fDur, fAge));
              vec3 dF = vWorld - uFlashPos[i].xyz;
              float rad = uFlashPos[i].w;
              internalLight += uFlashData[i].z * pulse * exp(-dot(dF, dF) / (rad * rad));
            }
          }
          // Localized translucent backlighting: surrounding smoke saturates richly, compact inner hearts trigger crisp Bloom!
          float scatter = min(internalLight, 1.40) * (0.45 + 0.55 * (1.0 - min(density, 1.0) * 0.38));
          litCol += vMain * min(scatter, 0.80) * 0.26;
          litCol += uFlashTint * pow(min(scatter, 1.28), 2.10) * 0.66;
          litCol = min(litCol, vec3(0.96));

          // Natural semi-transparent Moon transmission when rainbow plumes sweep IN FRONT OF the Moon!
          float moonAlign = max(0.0, dot(normalize(vRay), uMoon));
          float moonDiscTrans = pow(moonAlign, 105.0) * 0.56 + pow(moonAlign, 22.0) * 0.20;
          litCol += vec3(0.62, 0.76, 0.98) * moonDiscTrans * (0.30 + 0.70 * (1.0 - min(density, 1.0) * 0.55));

          float alpha = clamp(density * vAlpha * 0.96, 0.0, 0.91);
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(litCol, alpha);
        }
      `
    });
    const mesh = new THREE.Mesh(geo, mat);
    layer(mesh, start, end, false, opts.renderOrder ?? 2);
    return mesh;
  }

  // =========================================================================
  // 3. GPU DUAL-LAYER CURL-NOISE LUMINOUS SMOKE RIBBONS (BLUE METEOR SHOWER!)
  //    - Wide curling glowing cobalt smoke hugging right behind every falling meteor
  //    - Internal illumination from blazing meteor head & sparks + Soft-Edge feathering
  //    - NormalBlending at renderOrder=2 -> naturally veils the Moon in glowing cobalt mist!
  // =========================================================================
  function mountMeteorSmokeRibbons(ribbons, start, end, fadeOut = 1.1, floorY = 15.0, opacityScale = 0.50) {
    if (!ribbons.length) return;
    const plane = new THREE.PlaneGeometry(1, 1, 20, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.attributes.position);
    geo.setAttribute('uv', plane.attributes.uv);

    const aOrigin = [], aVel = [], aForce = [], aTiming = [], aCol = [], aGlow = [];
    for (const r of ribbons) {
      aOrigin.push(r.origin[0], r.origin[1], r.origin[2]);
      aVel.push(r.vel[0], r.vel[1], r.vel[2]);
      aForce.push(r.forces[0], r.forces[1], r.forces[2]);
      aTiming.push(r.t, r.travel, r.life, r.tail);
      aCol.push(r.smokeCol[0], r.smokeCol[1], r.smokeCol[2], r.width);
      aGlow.push(r.glowCol[0], r.glowCol[1], r.glowCol[2], r.seed);
    }
    geo.instanceCount = ribbons.length;
    geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(new Float32Array(aOrigin), 3));
    geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(new Float32Array(aVel), 3));
    geo.setAttribute('aForce', new THREE.InstancedBufferAttribute(new Float32Array(aForce), 3));
    geo.setAttribute('aTiming', new THREE.InstancedBufferAttribute(new Float32Array(aTiming), 4));
    geo.setAttribute('aCol', new THREE.InstancedBufferAttribute(new Float32Array(aCol), 4));
    geo.setAttribute('aGlow', new THREE.InstancedBufferAttribute(new Float32Array(aGlow), 4));

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        ...common,
        uNoise: { value: noise },
        uWindow: { value: new THREE.Vector3(start, end, fadeOut) },
        uFloorY: { value: floorY },
        uOpacity: { value: opacityScale }
      },
      vertexShader: `
        uniform float uPhase, uResH, uAspect, uFloorY;
        uniform vec3 uWindow;
        attribute vec3 aOrigin, aVel, aForce;
        attribute vec4 aTiming, aCol, aGlow;
        varying vec2 vUv;
        varying vec3 vSmokeCol, vGlowCol, vRay;
        varying float vAlpha, vSeed, vAge, vTrailAge;
        void main() {
          float age = uPhase - aTiming.x;
          float life = aTiming.z;
          if (age <= 0.0 || age >= life) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vAlpha = 0.0;
            return;
          }
          float head = min(age, aTiming.y);
          float s = mix(max(0.0, head - aTiming.w), head, uv.x);
          float trailAge = max(0.0, head - s);
          float drag = aForce.x;
          float decay = exp(-drag * s);
          vec3 terminal = vec3(aForce.z, -aForce.y / drag, 0.0);
          vec3 world = aOrigin + terminal * s + (aVel - terminal) * ((1.0 - decay) / drag);
          // Slight lateral curl billow expansion as the smoke wake ages
          float billowExpand = 1.0 + 2.65 * pow(1.0 - uv.x, 0.78) * min(1.3, 0.55 + age * 0.25);
          world.x += sin(s * 2.1 + aGlow.w * 29.0 + uPhase * 0.9) * 0.85 * trailAge;
          vec3 tangent = terminal + (aVel - terminal) * decay;

          vec4 clip = projectionMatrix * viewMatrix * vec4(world, 1.0);
          float z = clip.w;
          vec4 dir = projectionMatrix * viewMatrix * vec4(tangent, 0.0);
          vec2 axis = (dir.xy * z - clip.xy * dir.w) * vec2(uAspect, 1.0);
          vec2 perp = vec2(-axis.y, axis.x) / max(length(axis), 0.0001);

          // Wide lush smoke ribbon measured in world-perspective pixels (7x-14x wider than star wire!)
          float resolution = clamp(uResH / 900.0, 0.8, 1.8);
          float pxHalf = aCol.w * billowExpand * clamp(145.0 / max(28.0, z), 0.55, 1.95) * resolution;
          clip.xy += perp * (uv.y * 2.0 - 1.0) * (2.0 * pxHalf / uResH) * z / vec2(uAspect, 1.0);

          float p = age / life;
          float env = smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.55, 1.0, p));
          env *= 1.0 - smoothstep(uWindow.y - uWindow.z, uWindow.y, uPhase);
          if (uFloorY > -500.0) env *= smoothstep(uFloorY, uFloorY + 14.0, world.y);
          // Soft-particle style near-camera depth fade
          env *= smoothstep(6.0, 24.0, z);

          vUv = uv;
          vSmokeCol = aCol.rgb;
          vGlowCol = aGlow.rgb;
          vRay = world - cameraPosition;
          vAlpha = env;
          vSeed = aGlow.w;
          vAge = age;
          vTrailAge = trailAge;
          gl_Position = clip;
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform sampler2D uNoise;
        uniform vec3 uMoon;
        uniform float uPhase, uOpacity;
        varying vec2 vUv;
        varying vec3 vSmokeCol, vGlowCol, vRay;
        varying float vAlpha, vSeed, vAge, vTrailAge;
        void main() {
          if (vAlpha < 0.004) discard;
          float u = vUv.x;
          float y = vUv.y * 2.0 - 1.0;

          // Animated 2-octave Curl-Noise smoke turbulence billowing along the meteor wake
          vec2 nUv = vec2(u * 2.6 - uPhase * 0.24 + vSeed * 5.7, y * 0.62 + vSeed * 3.1);
          vec3 n1 = texture2D(uNoise, nUv).rgb;
          vec3 n2 = texture2D(uNoise, nUv * 2.25 + vec2(-0.18 * uPhase, 0.22 * vSeed)).rgb;
          vec2 curl = (n1.rg - 0.5) * 0.62 + (n2.gb - 0.5) * 0.34;
          float wy = y + curl.y * (0.42 + 0.45 * (1.0 - u));
          float across = abs(wy);
          if (across >= 1.0) discard;

          // Soft velvety cross-section + wispy curl-broken edges (ZERO hard ribbon lines!)
          float softEdge = pow(max(0.0, 1.0 - across * across), 1.55);
          float billow = clamp(0.46 + 0.62 * n1.r + 0.36 * n2.g - 0.34 * across, 0.0, 1.35);
          // Smooth entry right behind blazing meteor head & gradual dissipation into cobalt mist
          float lenMask = smoothstep(0.0, 0.38, u) * smoothstep(1.0, 0.91, u);
          float density = softEdge * billow * lenMask;
          if (density < 0.008) discard;

          // Intense internal illumination from the blazing star head & trailing incandescent sparks!
          float coreGlow = exp(-wy * wy * 4.8) * (0.42 + 0.88 * pow(u, 1.35));
          float headBlaze = exp(-pow((1.0 - u) * 5.2, 2.0)) * exp(-wy * wy * 2.4);
          float sparkFlicker = 0.85 + 0.15 * sin(u * 26.0 + vSeed * 53.0 - uPhase * 9.0);

          // Deep cobalt shadow edges -> electric luminous blue body -> incandescent ice-cyan core glow!
          vec3 shadowCobalt = vSmokeCol * 0.24;
          vec3 bodyCol = mix(shadowCobalt, vSmokeCol * 0.78, clamp(billow * 0.85, 0.0, 1.0));
          vec3 litCol = bodyCol * (0.58 + 0.48 * coreGlow)
                      + vGlowCol * (coreGlow * 0.38 + headBlaze * 0.68) * sparkFlicker;
          // Keep luminous cobalt deeply saturated (identical to main-link Blue Meteor Shower!)
          litCol = min(litCol, vec3(0.54, 0.82, 1.22));

          // Natural lunar veil glow when cobalt smoke sweeps IN FRONT OF the Moon
          float moonAlign = max(0.0, dot(normalize(vRay), uMoon));
          litCol += vec3(0.50, 0.72, 1.0) * (pow(moonAlign, 95.0) * 0.42 + pow(moonAlign, 20.0) * 0.16) * (1.0 - density * 0.45);

          float alpha = clamp(density * vAlpha * uOpacity, 0.0, min(0.64, uOpacity * 1.28));
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(litCol, alpha);
        }
      `
    });
    layer(new THREE.Mesh(geo, mat), start, end, false, 2);
  }

  // =========================================================================
  // 4. SPECTACLE A: 生命之树 (TREE OF LIFE — 42,000 GPU DRONE LIGHTS + GOLDEN WATERFALL)
  //    ?show=bloom (t = 11.0s .. 21.8s) + 千轮百花 (22.0s .. 33.7s)
  // =========================================================================
  function buildTreeOfLife() {
    const start = 11.0, end = 21.8;
    const basis = stageBasis(15.2, 174);
    // Anchor root base cleanly along the distant mountain ridge (ndcY ≈ -0.49) so crown has starry breathing room below top bar!
    const basePos = basis.center.clone()
      .addScaledVector(basis.right, -0.04 * basis.halfW)
      .addScaledVector(basis.up, -0.49 * basis.halfH);
    const R = basis.right, U = basis.up, F = basis.fwd;
    const toWorld = (lx, ly, lz) => [
      basePos.x + R.x * lx + U.x * (ly * 0.90) + F.x * lz,
      basePos.y + R.y * lx + U.y * (ly * 0.90) + F.y * lz,
      basePos.z + R.z * lx + U.z * (ly * 0.90) + F.z * lz
    ];

    // Palette:
    // - Original multicolor: Deep Electric Blue-Cyan Canopy + Silver-White Trunk + Fiery Molten-Gold Waterfall!
    // - Theme 01..20 mode: Trunk & Roots & Hanging Waterfall ALWAYS stay radiant Fiery Molten Gold!
    //   Only the vast 23,500-point canopy & bough blossoms bloom in 60% Theme Main + 25% Adjacent Harmonies + 15% Silver/Gold starlight!
    const treeCyan = theme ? mix(theme.lightEdge, theme.adj1Soft ?? theme.coreNorm, 0.35) : color('#1ee2ff');
    const treeBlue = theme ? theme.main : color('#146eff');
    const treeTeal = theme ? (theme.adj1 ?? theme.soft) : color('#22f0d6');
    const treeAdj2 = theme ? (theme.adj2 ?? theme.soft) : color('#36b6ff');
    const treeIce = classicSilver;
    const treeDeep = theme ? theme.ember : color('#08309c');
    const trunkSilver = theme ? color('#fff0bf') : color('#eef6ff');
    const trunkMist = theme ? color('#ffbe46') : color('#a6ccf4');
    const trunkSlate = theme ? color('#c67418') : color('#4b74b0');
    const wfGold = color('#ffaa18');
    const wfWarm = color('#ffe07a');
    const wfHot = color('#fff8dc');

    // Sound & dynamic mountain/cloud illumination cues
    const crownWorld = toWorld(0, 56, 0);
    const rootWorld = toWorld(0, 6, 0);
    soundCues.push(
      { t: 11.1, pos: rootWorld, lift: 1.9, light: treeCyan, intensity: 1.5, decay: 0.42 },
      { t: 12.6, pos: crownWorld, scale: 0.92, light: treeCyan, intensity: 2.4, decay: 0.24 },
      { t: 13.5, pos: toWorld(-32, 42, 0), scale: 0.65, light: wfGold, intensity: 2.1, decay: 0.26 },
      { t: 13.8, pos: toWorld(32, 42, 0), scale: 0.65, light: wfGold, intensity: 2.1, decay: 0.26 },
      { t: 15.2, pos: crownWorld, crackle: 12, light: wfGold, intensity: 1.9, decay: 0.28 },
      { t: 17.4, pos: crownWorld, crackle: 10, light: wfGold, intensity: 1.7, decay: 0.30 }
    );

    // ---------------------------------------------------------------------
    // Layer A & B: 42,000+ GPU Breathing Drone-Light Point Cloud (1 Draw Call!)
    //   - 14 spiraling luminous roots flaring across the base
    //   - 12 thick braided interwoven trunk strands + organic bark volume
    //   - 26 sweeping primary boughs + 78 secondary limbs
    //   - 36 organic overlapping 3D foliage cloud lobes (lush giant World-Tree canopy!)
    // ---------------------------------------------------------------------
    const posArr = [], colArr = [], metaArr = []; // meta: [birthT, sizePx, seed, role]
    function pushDrone(lx, ly, lz, rgb, birthT, sizePx, role) {
      const w = toWorld(lx, ly, lz);
      posArr.push(w[0], w[1], w[2]);
      colArr.push(rgb[0], rgb[1], rgb[2]);
      metaArr.push(birthT, sizePx, rand(), role);
    }

    // 1) Spiraling Glowing Roots (14 swirling tendrils + glowing ground root vortex ~5,200 drones)
    const rootCount = 14;
    for (let r = 0; r < rootCount; r++) {
      const baseAng = (r / rootCount) * TAU + between(-0.14, 0.14);
      const maxRad = between(22, 34);
      const twistDir = r % 2 === 0 ? 1 : -1;
      const ptsPerRoot = 300;
      for (let k = 0; k < ptsPerRoot; k++) {
        const s = k / (ptsPerRoot - 1); // 0 = outer tip -> 1 = trunk merge
        const inv = 1 - s;
        const rad = 4.2 + maxRad * Math.pow(inv, 1.38);
        const ang = baseAng + twistDir * 1.15 * inv + Math.sin(s * 6.0 + r) * 0.12;
        const y = Math.pow(s, 2.2) * 14.5 + Math.sin(s * 5.0 + r) * 0.75 * inv;
        const thickness = 0.55 + 1.65 * Math.pow(s, 1.4);
        const lx = Math.cos(ang) * rad + between(-thickness, thickness);
        const lz = Math.sin(ang) * rad * 0.58 + between(-thickness, thickness);
        const ly = y + between(-thickness * 0.55, thickness * 0.65);
        const col = rand() < 0.46 ? trunkSilver : (rand() < 0.80 ? trunkMist : trunkSlate);
        const birth = 11.0 + 0.85 * (1 - s * 0.65) + rand() * 0.24;
        pushDrone(lx, ly, lz, col, birth, between(2.2, 4.0), 0.0);
      }
    }
    // Delicate silver-blue ground vortex ring sparkles beneath roots
    for (let k = 0; k < 1000; k++) {
      const ang = rand() * TAU;
      const rad = 6.0 + Math.sqrt(rand()) * 28.0;
      const ly = between(-0.8, 3.2) * (1 - rad / 38.0);
      const col = rand() < 0.55 ? trunkMist : treeCyan;
      pushDrone(Math.cos(ang) * rad, ly, Math.sin(ang) * rad * 0.55, col, 11.08 + (rad / 34.0) * 0.72 + rand() * 0.28, between(2.4, 4.6), 0.0);
    }

    // 2) Thick Multi-Strand Interwoven Trunk (12 braided helical strands ~7,200 drones)
    const trunkH = 44.0;
    const strandCount = 12;
    const trunkProfileR = (h) => {
      // Wide root buttress -> strong sculptural waist -> flared crown fork
      const buttress = 7.4 * Math.exp(-h * 4.4);
      const waist = 4.2 + 0.55 * Math.sin(h * Math.PI);
      const crownFlare = 6.2 * Math.pow(Math.max(0, (h - 0.62) / 0.38), 1.85);
      return buttress + waist + crownFlare;
    };
    const trunkCenterX = (h) => Math.sin(h * 2.4) * 1.65 - 0.8 * h;
    for (let st = 0; st < strandCount; st++) {
      const ang0 = (st / strandCount) * TAU;
      const twistRate = (st % 2 === 0 ? 1 : -1) * between(2.1, 3.1);
      const ptsPerStrand = 580;
      for (let k = 0; k < ptsPerStrand; k++) {
        const h = k / (ptsPerStrand - 1);
        const y = 3.0 + h * trunkH;
        const rad = trunkProfileR(h) * between(0.76, 1.08);
        const ang = ang0 + h * twistRate + Math.sin(h * 7.0 + st) * 0.16;
        const jitter = 0.72 + 0.65 * Math.pow(1 - h, 1.5);
        const lx = trunkCenterX(h) + Math.cos(ang) * rad + between(-jitter, jitter);
        const lz = Math.sin(ang) * rad * 0.72 + between(-jitter, jitter);
        const ly = y + between(-0.45, 0.45);
        // Sculpted silver-white luminous braided trunk strands over cool silver-slate grooves (ZERO flat white blowout!)
        const isVein = k % 5 === 0 || st % 3 === 0;
        const col = isVein
          ? (rand() < 0.65 ? trunkSilver : trunkMist)
          : (rand() < 0.52 ? trunkMist : trunkSlate);
        const birth = 11.20 + h * 1.38 + rand() * 0.20;
        pushDrone(lx, ly, lz, col, birth, isVein ? between(2.4, 4.1) : between(1.9, 3.2), 1.0);
      }
    }

    // 3) Sweeping Primary Boughs & Secondary Branches (~7,400 drones)
    const boughTips = [];
    const primaryCount = 26;
    for (let b = 0; b < primaryCount; b++) {
      // Spread intentionally wide in X for grand 16:9 silhouette while retaining full 3D depth
      const u = (b + 0.5) / primaryCount;
      const az = (b / primaryCount) * TAU + between(-0.11, 0.11);
      const sideBias = Math.cos(az);
      const depthBias = Math.sin(az);
      const tier = b % 3; // 0: low wide sweeping bough, 1: mid arch, 2: upper crown spire
      const lenX = (tier === 0 ? between(48, 66) : tier === 1 ? between(34, 52) : between(14, 34)) * (0.78 + 0.28 * Math.abs(sideBias));
      const lenY = tier === 0 ? between(10, 20) : tier === 1 ? between(20, 31) : between(29, 41);
      const startY = trunkH + (tier === 0 ? -3.0 : tier === 1 ? 0.5 : 3.0) + between(-1.5, 1.5);
      const p0 = [trunkCenterX(0.95) + sideBias * 4.0, startY, depthBias * 3.5];
      const p1 = [
        p0[0] + sideBias * lenX * 0.55,
        startY + lenY * 0.78 + between(2, 6),
        p0[2] + depthBias * lenX * 0.24
      ];
      const p2 = [
        p0[0] + sideBias * lenX,
        startY + lenY - (tier === 0 ? between(4, 9) : between(0, 4)),
        p0[2] + depthBias * lenX * 0.34
      ];
      boughTips.push({ p0, p1, p2, tier, sideBias, depthBias });

      const sampleBez = (t) => {
        const it = 1 - t;
        return [
          it * it * p0[0] + 2 * it * t * p1[0] + t * t * p2[0],
          it * it * p0[1] + 2 * it * t * p1[1] + t * t * p2[1],
          it * it * p0[2] + 2 * it * t * p1[2] + t * t * p2[2]
        ];
      };
      const ptsPerBough = 175;
      for (let k = 0; k < ptsPerBough; k++) {
        const s = k / (ptsPerBough - 1);
        const q = sampleBez(s);
        const thick = (1 - s * 0.76) * 2.15;
        const col = rand() < 0.26 ? treeIce : (rand() < 0.68 ? treeCyan : treeBlue);
        const birth = 12.15 + s * 1.15 + rand() * 0.25;
        pushDrone(
          q[0] + between(-thick, thick),
          q[1] + between(-thick * 0.8, thick * 0.8),
          q[2] + between(-thick, thick),
          col, birth, between(3.2, 5.6), 1.0
        );
      }

      // 3 Secondary sub-branches forking off each primary bough
      for (let sub = 0; sub < 3; sub++) {
        const forkS = 0.36 + sub * 0.22 + between(-0.05, 0.05);
        const f0 = sampleBez(forkS);
        const fDir = (sub % 2 === 0 ? 1 : -1);
        const fEnd = [
          f0[0] + sideBias * between(10, 20) + fDir * between(4, 11),
          f0[1] + between(6, 15),
          f0[2] + depthBias * between(5, 12) + fDir * between(-5, 5)
        ];
        for (let k = 0; k < 36; k++) {
          const s = k / 35;
          const arch = 4.0 * s * (1 - s) * 3.2;
          const thick = (1 - s * 0.7) * 1.05;
          const col = rand() < 0.55 ? treeCyan : treeTeal;
          pushDrone(
            f0[0] + (fEnd[0] - f0[0]) * s + between(-thick, thick),
            f0[1] + (fEnd[1] - f0[1]) * s + arch + between(-thick, thick),
            f0[2] + (fEnd[2] - f0[2]) * s + between(-thick, thick),
            col, 12.55 + forkS * 0.7 + s * 0.65 + rand() * 0.22, between(2.8, 4.8), 1.0
          );
        }
      }
    }

    // 4) Vast Volumetric Cyan-Blue Drone-Light Canopy (~23,500 drones across 38 sculpted foliage lobes!)
    const lobes = [];
    // Place foliage cloud lobes around bough tips + grand central crown dome for natural layered world-tree silhouette
    for (const bt of boughTips) {
      lobes.push({
        c: [bt.p2[0], bt.p2[1] + between(1.5, 5.0), bt.p2[2]],
        rx: between(13, 21), ry: between(8.5, 14.5), rz: between(10, 16),
        weight: bt.tier === 0 ? 1.15 : 1.0
      });
    }
    // 12 lush upper dome & mid-canopy bridge lobes (keeping subtle organic sky gaps!)
    const extraLobes = [
      [0, 82, 0, 26, 14, 18, 1.45],
      [-24, 78, 4, 22, 13, 15, 1.25],
      [24, 77, -3, 22, 13, 15, 1.25],
      [-44, 68, 6, 20, 12, 14, 1.15],
      [44, 67, -5, 20, 12, 14, 1.15],
      [-58, 56, 3, 17, 11, 12, 1.10],
      [58, 55, -2, 17, 11, 12, 1.10],
      [-16, 65, 10, 19, 11, 14, 1.05],
      [18, 64, 9, 19, 11, 14, 1.05],
      [0, 72, -10, 24, 13, 15, 1.10],
      [-36, 56, -8, 18, 11, 13, 1.0],
      [36, 57, 8, 18, 11, 13, 1.0]
    ];
    for (const [cx, cy, cz, rx, ry, rz, weight] of extraLobes) {
      lobes.push({ c: [cx, cy, cz], rx, ry, rz, weight });
    }

    const totalWeight = lobes.reduce((s, l) => s + l.weight, 0);
    const canopyTargetCount = 23500;
    for (const lobe of lobes) {
      const nPts = Math.round(canopyTargetCount * (lobe.weight / totalWeight));
      for (let k = 0; k < nPts; k++) {
        // Biased toward outer foliage shell (r^0.42) for crisp sculpted 3D crown volume!
        const u = rand() * 2 - 1;
        const th = rand() * TAU;
        const sq = Math.sqrt(Math.max(0, 1 - u * u));
        const shellR = Math.pow(rand(), 0.36);
        // Gently flatten lower side of each canopy cloud for realistic umbrella-like foliage layering
        const yRaw = u < 0 ? u * 0.72 : u * 1.05;
        const lx = lobe.c[0] + sq * Math.cos(th) * lobe.rx * shellR;
        const ly = lobe.c[1] + yRaw * lobe.ry * shellR;
        const lz = lobe.c[2] + sq * Math.sin(th) * lobe.rz * shellR;
        // Volumetric height/shell shading: outer upper tips glow electric aqua-white, inner lower depths glow rich sapphire-blue!
        const topGlow = THREE.MathUtils.clamp((yRaw + 0.5) * 0.7 + shellR * 0.45, 0, 1);
        let col;
        const rPick = rand();
        if (topGlow > 0.76 && rPick < 0.24) col = treeIce; // Crisp titanium silver starlight tips!
        else if (rPick < 0.56) col = mix(treeBlue, treeCyan, topGlow); // ~56% Theme Main gradient
        else if (rPick < 0.76) col = mix(treeCyan, treeTeal, rand() * 0.75); // Adjacent Harmony #1
        else if (rPick < 0.86) col = mix(treeAdj2, treeIce, 0.25 * topGlow); // Adjacent Harmony #2
        else if (rPick < 0.93) col = mix(treeDeep, treeBlue, 0.35 + 0.65 * topGlow);
        else col = wfWarm; // Warm golden firefly buds inside the canopy!
        const radFromCrown = Math.hypot(lx, (ly - 56) * 1.25) / 76.0;
        const birth = 12.25 + radFromCrown * 1.35 + rand() * 0.55;
        const pxSize = topGlow > 0.72 ? between(3.2, 6.0) : between(2.4, 4.6);
        pushDrone(lx, ly, lz, col, birth, pxSize, 2.0);
      }
    }

    // Mount all ~43,000 Drone Points in ONE single GPU Points draw call!
    const treeGeo = new THREE.BufferGeometry();
    treeGeo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    treeGeo.setAttribute('aColor', new THREE.Float32BufferAttribute(colArr, 3));
    treeGeo.setAttribute('aMeta', new THREE.Float32BufferAttribute(metaArr, 4));
    const treeMat = new THREE.ShaderMaterial({
      ...additive,
      depthTest: true,
      uniforms: {
        ...common,
        uWindow: { value: new THREE.Vector3(start, end, 1.85) },
        uCrownCenter: { value: new THREE.Vector3(...crownWorld) }
      },
      vertexShader: `
        uniform float uPhase, uResH, uDpr;
        uniform vec3 uWindow, uCrownCenter;
        attribute vec3 aColor;
        attribute vec4 aMeta; // birthT, sizePx, seed, role (0=root, 1=trunk/branch, 2=canopy)
        varying vec3 vColor;
        varying float vAlpha, vSparkle;
        void main() {
          float age = uPhase - aMeta.x;
          if (age <= 0.0) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            gl_PointSize = 1.0;
            vAlpha = 0.0;
            return;
          }
          float seed = aMeta.z;
          float role = aMeta.w;
          float appear = smoothstep(0.0, 0.45, age);
          float dissolve = 1.0 - smoothstep(uWindow.y - uWindow.z - seed * 0.55, uWindow.y, uPhase);
          float alpha = appear * dissolve;
          if (alpha < 0.004) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            gl_PointSize = 1.0;
            vAlpha = 0.0;
            return;
          }

          // Subtle drone convergence on formation + organic hovering breath + gentle firefly drift on exit
          vec3 p = position;
          float settle = pow(1.0 - appear, 2.0);
          p += normalize(position - uCrownCenter + vec3(0.001)) * (-settle * (role > 1.5 ? 5.5 : 2.2));
          float hoverT = uPhase * (1.1 + 0.7 * seed) + seed * 41.0;
          float hoverAmp = role > 1.5 ? 0.42 : 0.16;
          p.x += sin(hoverT) * hoverAmp;
          p.y += cos(hoverT * 1.23 + 1.1) * hoverAmp * 0.85;
          p.z += sin(hoverT * 0.87 + 2.3) * hoverAmp;
          // Graceful upward-outward stardust scatter during final dissolve
          float exitT = smoothstep(uWindow.y - uWindow.z - 0.35, uWindow.y, uPhase);
          p.y += exitT * exitT * (2.5 + 4.5 * seed);
          p.x += exitT * sin(seed * 63.0) * 3.8;

          // Rippling bioluminescent shimmer wave — calibrated so dense trunk/roots show every braided strand cleanly without clipping white!
          float wave = 0.5 + 0.5 * sin(uPhase * 2.1 - length(position.xy - uCrownCenter.xy) * 0.065 + seed * 3.2);
          float twinkle = pow(0.5 + 0.5 * sin(uPhase * (4.2 + 5.8 * seed) + seed * 197.0), 3.0);
          float energy = role < 0.5
            ? (0.24 + 0.14 * wave + 0.30 * twinkle)
            : (role < 1.5 ? (0.20 + 0.14 * wave + 0.28 * twinkle) : (0.32 + 0.24 * wave + 0.56 * twinkle));

          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(12.0, -mv.z);
          float persp = clamp(165.0 / dist, 0.55, 1.55);
          float resScale = clamp(uResH / 900.0, 0.75, 1.55);
          gl_PointSize = clamp(aMeta.y * persp * resScale * (0.82 + 0.32 * twinkle), 1.3, 12.0);
          gl_Position = projectionMatrix * mv;

          vColor = aColor;
          vAlpha = alpha * energy;
          vSparkle = twinkle;
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec3 vColor;
        varying float vAlpha, vSparkle;
        void main() {
          if (vAlpha < 0.005) discard;
          vec2 d = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(d, d);
          if (r2 >= 1.0) discard;
          float edgeZero = pow(max(0.0, 1.0 - sqrt(r2)), 3.0);
          float core = exp(-r2 * 16.0);
          float halo = exp(-r2 * 4.2) * 0.22;
          float intensity = (core + halo) * edgeZero * vAlpha;
          if (intensity < 0.004) discard;
          // Saturated electric cyan/sapphire drone point with pinpoint sparkle (never blows trunk to flat white!)
          vec3 col = vColor * 0.72 + vec3(0.68, 0.96, 1.0) * core * (0.14 + 0.32 * vSparkle);
          gl_FragColor = vec4(col * intensity, 1.0);
        }
      `
    });
    layer(new THREE.Points(treeGeo, treeMat), start, end, false, 3);

    // ---------------------------------------------------------------------
    // Layer C: Braided Luminous Trunk/Branch Core Filaments + Blazing Golden Waterfall Fringes!
    // ---------------------------------------------------------------------
    const waterfall = flights(start, end, 1.65, false, 4);

    // Subtle interwoven energy veins ascending the braided trunk (reinforces sculptural trunk silhouette!)
    for (let i = 0; i < 16; i++) {
      const ang0 = (i / 16) * TAU;
      const lx0 = Math.cos(ang0) * 6.8;
      const lz0 = Math.sin(ang0) * 4.5;
      const lx1 = trunkCenterX(0.96) + Math.cos(ang0 + 1.8) * 5.2;
      const lz1 = Math.sin(ang0 + 1.8) * 3.6;
      const p0 = toWorld(lx0, 1.0, lz0);
      const p1 = toWorld(lx1, trunkH + 2.0, lz1);
      const forces = [0.50, 9.81, 0];
      const dur = 1.65;
      const f = -Math.expm1(-forces[0] * dur) / forces[0];
      const vel = p1.map((x, idx) => (x - p0[idx]) / f);
      vel[1] += forces[1] * (dur - f) / (forces[0] * f);
      const col = i % 3 === 0 ? trunkSilver : trunkMist;
      waterfall.arc(p0, vel, forces, 11.05 + (i % 4) * 0.08, dur, 9.4, dur, 0.54, col, 0.30);
    }

    // 32 DENSE BUNDLED MOLTEN-GOLD COLD-FIREWORK WATERFALL TASSEL GROUPS along the ENTIRE lower canopy rim!
    // Each cluster ignites 4-5 tightly bundled warm molten-gold strands across 4 continuous waves (t = 13.1s .. 19.4s)!
    const groupCount = 32;
    for (let g = 0; g < groupCount; g++) {
      const u = (g + 0.5) / groupCount;
      const xn = u * 2 - 1;
      const baseLx = xn * 64.0 + between(-1.0, 1.0);
      const archY = 47.0 - 6.8 * xn * xn + Math.sin(xn * 9.0) * 2.8 + between(-1.4, 1.8);
      const baseLz = Math.sin(g * 1.9) * 10.0 + between(-3.0, 3.0);
      const groupDelay = Math.abs(xn) * 0.52 + (g % 3) * 0.08;

      const strandsInGroup = 4 + (g % 2); // 4-5 bundled molten-gold strands per hanging tassel cluster
      for (let sIdx = 0; sIdx < strandsInGroup; sIdx++) {
        const subOffX = (sIdx - (strandsInGroup - 1) * 0.5) * 0.68 + between(-0.25, 0.25);
        const anchor = toWorld(baseLx + subOffX, archY + between(-0.9, 0.9), baseLz + between(-0.8, 0.8));
        for (let w = 0; w < 4; w++) {
          const t0 = 13.10 + groupDelay + w * 1.42 + sIdx * 0.05 + rand() * 0.22;
          if (t0 > 19.35) continue;
          const vx = xn * between(0.4, 1.8) + between(-1.1, 1.1);
          const vy = between(-4.2, 1.2);
          const vz = between(-1.4, 1.4);
          const forces = [between(0.46, 0.62), between(12.6, 16.2), between(-0.5, 0.5)];
          const life = between(2.35, 3.35);
          const tail = between(1.30, 2.05);
          const col = (sIdx + w) % 5 === 0 ? wfHot : ((sIdx + w) % 2 === 0 ? wfWarm : wfGold);
          waterfall.arc(anchor, [vx, vy, vz], forces, t0, life, life, tail, between(0.74, 1.14), col, 1.52);

          // Rich falling ember sparks flaking off every bundled waterfall tassel!
          const spN = 6;
          for (let k = 0; k < spN; k++) {
            const sAge = between(0.10, life * 0.88);
            const p = sampleBallistic(anchor, [vx, vy, vz], forces, sAge);
            const q = add(p, [between(-1.3, 1.3), -between(3.0, 8.8), between(-0.8, 0.8)]);
            waterfall.spark(p, q, t0 + sAge, between(0.55, 1.45), between(3.4, 5.8), k % 3 === 0 ? wfHot : wfGold, 1.24);
          }
        }
      }
    }

    // Secondary mid-canopy golden tassel clusters (14 bundled clusters tucked under upper branches!)
    for (let i = 0; i < 14; i++) {
      const xn = ((i + 0.5) / 14) * 2 - 1;
      const lx = xn * 44.0 + between(-2, 2);
      const ly = 58.0 - 5.2 * xn * xn + between(-2, 3);
      const lz = between(-8, 8);
      for (let sIdx = 0; sIdx < 3; sIdx++) {
        const anchor = toWorld(lx + (sIdx - 1) * 0.75, ly + between(-0.7, 0.7), lz);
        for (let w = 0; w < 3; w++) {
          const t0 = 13.65 + Math.abs(xn) * 0.45 + w * 1.65 + sIdx * 0.06 + rand() * 0.30;
          const vx = between(-1.5, 1.5), vy = between(-2.8, 1.6), vz = between(-1.2, 1.2);
          const forces = [0.55, between(11.8, 14.8), between(-0.4, 0.4)];
          const life = between(2.1, 2.95);
          waterfall.arc(anchor, [vx, vy, vz], forces, t0, life, life, between(1.05, 1.65), between(0.68, 1.00), wfWarm, 1.34);
          for (let k = 0; k < 4; k++) {
            const sAge = between(0.15, life * 0.82);
            const p = sampleBallistic(anchor, [vx, vy, vz], forces, sAge);
            waterfall.spark(p, add(p, [between(-1.1, 1.1), -between(2.5, 7.0), 0]), t0 + sAge, between(0.5, 1.2), between(3.0, 5.2), wfGold, 1.12);
          }
        }
      }
    }

    waterfall.finish();

    // ---------------------------------------------------------------------
    // Layer D: Whisper-Subtle Deep-Sapphire Canopy Airglow Only (ZERO muddy brownish lower haze!)
    // ---------------------------------------------------------------------
    const mistCells = [];
    for (let i = 0; i < 8; i++) {
      const xn = ((i + 0.5) / 8) * 2 - 1;
      const lx = xn * 48.0;
      const ly = 60.0 - 8.0 * xn * xn + between(-4, 6);
      const lz = between(-14, -4);
      mistCells.push({
        pos: toWorld(lx, ly, lz),
        vel: [between(-0.4, 0.4), 0.35, 0],
        drag: 0.40,
        radX: between(20, 28),
        radY: between(12, 17),
        seed: rand(),
        density: 0.28,
        col: scaleV(treeBlue, 0.45),
        shadow: scaleV(treeDeep, 0.25),
        alpha: 0.22,
        life: 9.0,
        t: 12.2 + Math.abs(xn) * 0.6,
        flashCol: treeCyan,
        flashPower: 0.14
      });
    }
    mountVolumetricPlumes(mistCells, start, end, { fadeOut: 2.0, steps: 8, curlAmp: 0.44, renderOrder: 2 });
  }

  function bloomShow() {
    buildTreeOfLife();

    // Preserve the Thousand Blossoms (千轮百花, t = 22s .. 33.7s) cleanly with Moon cutout removed!
    seed = 684518862;
    const garden = batch(22, 33.7);
    for (const [t, d, x, y, n] of [[22, 137, -0.39, 0.16, 31], [25.5, 164, 0.26, 0.07, 36], [29.5, 141, -0.06, 0.20, 40]]) {
      const center = onStage(t, d, x, y);
      soundCues.push({ t, pos: center, scale: 1.2, light: light, intensity: 2.0, decay: 0.42 });
      flower(garden, center, t, 10, light, 48, 1.18);
      for (let j = 0; j < n; j++) {
        const a = j * 2.39996323, r = Math.sqrt((j + 0.3) / n);
        const off = [Math.cos(a) * r * d * (n === 40 ? 0.72 : 0.51), Math.sin(a) * r * d * 0.26, between(-14, 14)];
        const p = add(center, off);
        const rgb = pick(gems);
        const delay = 0.46 + 0.65 * r + rand() * 0.23;
        garden.arc(center, p, [0, 5.6, 0], t, delay, delay + 0.38, 0.46, 0.68, light, 0.54);
        flower(garden, p, t + delay, between(4.2, 9.1), rgb, 34, between(1.6, 2.36), 5);
        for (let c = 0; c < 4; c++) {
          const v = c * Math.PI * 0.5;
          garden.arc(p, add(p, [Math.sin(v) * 4, Math.cos(v) * 4, 0]), [0, 0, 0],
            t + delay + 0.18, 0.44, 0.92, 1, 1.14, diamond, 1.6);
        }
      }
    }
    garden.finish();
  }

  // =========================================================================
  // 5. SPECTACLE B & C: 七彩祥云 (INTERLOCKING PARABOLIC SMOKE-COMET ARCH)
  //                     + 蓝色流星雨 (COBALT SMOKE METEORS + CURLING LOW WISPS)
  //    ?show=cloud (default)
  // =========================================================================
  function cloudShow() {
    // ---------------------------------------------------------------------
    // SPECTACLE B: 七彩祥云 (t = 11.0s .. 21.2s)
    //   - 52 curved parabolic smoke-comet plumes interwoven into a grand irregular rainbow arch!
    //   - ZERO isolated round cotton-candy balls: curved gouache brushstrokes shooting up, cresting & cascading down both flanks!
    //   - 10 real 3D internal white-hot burst lights physically illuminating neighboring colored smoke from within!
    //   - Right wing passes naturally IN FRONT OF the Moon (occluding & softly transmitting moonlight!)
    //   - 460+ ultra-fine varying-length gold & silver weeping rain filaments hanging cleanly above the hills!
    // ---------------------------------------------------------------------
    const cloudStart = 11.0, cloudEnd = 21.2;
    const launchBatch = flights(cloudStart, cloudEnd, 1.35, false, 4);
    const rainBatch = flights(cloudStart, cloudEnd, 1.35, false, 4, 15.0);

    // SPECTACLE B EXEMPTION: 七彩祥云 ALWAYS keeps its iconic painterly full-spectrum rainbow arch across ALL themes 01..20!
    // Never dyed monochrome under ?theme=01..20 — preserves crimson, tangerine, saffron, coral, sky-blue, peacock-emerald & orchid!
    const palette = [
      { col: color('#eb1c3a'), shadow: color('#2e0309') }, // 0: Crimson Red
      { col: color('#f56212'), shadow: color('#381002') }, // 1: Fiery Tangerine Orange
      { col: color('#f5be14'), shadow: color('#362202') }, // 2: Saffron Gold Yellow
      { col: color('#f45c8a'), shadow: color('#320816') }, // 3: Coral-Salmon Pink
      { col: color('#1ea0fa'), shadow: color('#031838') }, // 4: Sky Cerulean Blue
      { col: color('#16ba70'), shadow: color('#032616') }, // 5: Peacock Emerald Green
      { col: color('#cf54ec'), shadow: color('#200630') }  // 6: Soft Orchid Violet-Pink
    ];

    const flashWarm = color('#fff6e4');
    const flashCool = color('#eef8ff');
    const rainGold = color('#ffd46c');
    const rainSilver = color('#f2f8ff');

    // Reference stage anchored right at the grand showcase apex so the arch forms one coherent 3D sky monument
    const bArch = stageBasis(13.8, 210);
    const archPt = (nx, ny, dz = 0) => [
      bArch.center.x + bArch.right.x * (nx * bArch.halfW) + bArch.up.x * (ny * bArch.halfH) + bArch.fwd.x * dz,
      bArch.center.y + bArch.right.y * (nx * bArch.halfW) + bArch.up.y * (ny * bArch.halfH) + bArch.fwd.y * dz,
      bArch.center.z + bArch.right.z * (nx * bArch.halfW) + bArch.up.z * (ny * bArch.halfH) + bArch.fwd.z * dz
    ];
    const archVec = (vxR, vyU, vzF = 0) => [
      bArch.right.x * vxR + bArch.up.x * vyU + bArch.fwd.x * vzF,
      bArch.right.y * vxR + bArch.up.y * vyU + bArch.fwd.y * vzF,
      bArch.right.z * vxR + bArch.up.z * vyU + bArch.fwd.z * vzF
    ];

    // 10 Compact Internal White-Hot Burst Hearts (localized radii 16-22m -> crisp glowing pockets inside arch, ZERO screen whiteout!)
    const flashLights = [];
    const flashSpecs = [
      [-0.68, -0.02, 12.68, 17, 0.92, 1],
      [-0.50,  0.14, 12.46, 19, 1.05, 2],
      [-0.32,  0.22, 12.28, 20, 1.15, 0],
      [-0.14,  0.27, 12.14, 21, 1.22, 4],
      [ 0.04,  0.26, 12.22, 22, 1.25, 2],
      [ 0.22,  0.21, 12.38, 20, 1.16, 3],
      [ 0.39,  0.14, 12.56, 19, 1.06, 4],
      [ 0.55,  0.05, 12.74, 18, 0.96, 5],
      [ 0.70, -0.06, 12.92, 17, 0.88, 3],
      [ 0.00,  0.12, 12.84, 19, 1.02, 6]
    ];
    for (const [fIdx, [fx, fy, ft, rad, pow, colIdx]] of flashSpecs.entries()) {
      const fPos = archPt(fx, fy, between(-8, 8));
      flashLights.push({ pos: fPos, radius: rad, t: ft, duration: between(6.6, 7.8), power: pow, seed: rand() });
      // Launch crisp ascending mortar trails from below into 9 of the arch hearts!
      if (fIdx < 9) {
        const tint = palette[colIdx].col;
        shell(launchBatch, fPos, ft, 1.32, tint, fx, {
          scale: 0.76,
          light: tint,
          intensity: 2.15,
          decay: 0.32,
          flashSize: 22,
          flashPower: 3.6,
          frags: 30
        });
      }
      // Blazing white/ice-white/pink-white crackling flash pockets gleaming RIGHT INSIDE the arch!
      for (let s = 0; s < 18; s++) {
        const a = rand() * TAU, r = Math.sqrt(rand()) * 22;
        const sp = [fPos[0] + Math.cos(a) * r, fPos[1] + Math.sin(a) * r * 0.65, fPos[2] + between(-5, 5)];
        const st = ft + 0.08 + rand() * 3.8;
        const sCol = s % 3 === 0 ? flashCool : (s % 5 === 0 ? mix(palette[3].col, flashWarm, 0.55) : flashWarm);
        rainBatch.spark(sp, add(sp, [between(-1.4, 1.4), between(-2.2, 1.2), 0]), st, between(0.28, 0.65), between(16, 26), sCol, 3.8);
      }
      if (fIdx % 2 === 0) soundCues.push({ t: ft + 0.85, pos: fPos, crackle: 6 });
    }

    // Curated organically interwoven color indices across left -> center -> right (Photo 1 painterly intermingling!)
    const outerColorOrder = [1, 2, 5, 0, 3, 4, 2, 0, 3, 4, 1, 2, 0, 4, 2, 1, 3, 5, 4, 2, 5, 3, 1, 0, 2, 4, 1, 5];
    const innerColorOrder = [2, 3, 1, 5, 2, 0, 4, 3, 1, 5, 3, 0, 2, 6, 4, 0, 1, 3, 2, 5, 0, 4, 2, 1];
    const plumes = [];
    const archBillows = [];

    // Family 1: 28 Primary Thick Arch-Crown & Cascading-Flank Smoke-Comet Plumes
    for (let i = 0; i < 28; i++) {
      const xn = (i / 27) * 2 - 1; // -1 .. +1
      const cSpec = palette[outerColorOrder[i % outerColorOrder.length]];
      const mixNeighbor = i % 3 === 0 ? palette[outerColorOrder[(i + 1) % outerColorOrder.length]].col : cSpec.col;
      const col = mix(cSpec.col, mixNeighbor, 0.16);
      const sx = xn * 0.64 + between(-0.02, 0.02);
      // Tall grand sweeping arch crown in center, cascading dramatically toward both wings
      const sy = 0.06 - 0.24 * xn * xn + between(-0.04, 0.045);
      const dz = between(-14, 14);
      const origin = archPt(sx, sy, dz);

      // Expressive fountain arcs: center shoots tall & curls alternating left/right; flanks cascade generously outward & down!
      const isCenter = Math.abs(xn) < 0.36;
      const curlSign = isCenter ? (i % 2 === 0 ? 1 : -1) : Math.sign(xn);
      const vxR = isCenter
        ? curlSign * between(16, 36) + xn * 14
        : curlSign * between(32, 60);
      const vyU = isCenter
        ? between(56, 82)
        : between(36, 60) * (1.0 - 0.20 * Math.abs(xn));
      const vzF = between(-12, 12);
      const drag = between(0.74, 0.94);
      const grav = isCenter ? between(24, 32) : between(28, 38);
      const wind = curlSign * between(1.2, 3.6);
      const travel = isCenter ? between(1.55, 2.10) : between(1.85, 2.45);
      const tBirth = 12.06 + Math.abs(xn) * 0.80 + between(0.0, 0.24);
      const velVec = archVec(vxR, vyU, vzF);

      plumes.push({
        origin,
        vel: velVec,
        forces: [drag, grav, wind],
        t: tBirth,
        travel,
        life: between(7.5, 9.0),
        tail: travel + 0.4,
        width: between(34, 48),
        col,
        shadow: cSpec.shadow,
        seed: rand()
      });

      // Hybrid Volumetric Cauliflower Billows anchored right along the parabolic plume crest -> dense opaque 3D cloud mass, ZERO thin gaps!
      const crestP = sampleBallistic(origin, velVec, [drag, grav, wind], travel * 0.58);
      const tipP = sampleBallistic(origin, velVec, [drag, grav, wind], travel * 0.92);
      archBillows.push({
        pos: crestP,
        vel: [curlSign * between(1.6, 3.8), between(0.8, 2.2), between(-1, 1)],
        drag: 0.56,
        radX: between(18, 26),
        radY: between(14, 21),
        seed: rand(),
        density: 1.38,
        col,
        shadow: cSpec.shadow,
        alpha: 0.86,
        life: between(7.4, 8.8),
        t: tBirth + 0.22,
        flashCol: flashWarm,
        flashPower: i % 4 === 0 ? 0.55 : 0.16
      });
      if (i % 2 === 0) {
        archBillows.push({
          pos: tipP,
          vel: [curlSign * between(2.2, 4.4), between(-0.4, 1.2), between(-1, 1)],
          drag: 0.58,
          radX: between(15, 22),
          radY: between(12, 18),
          seed: rand(),
          density: 1.22,
          col: cSpec.col,
          shadow: cSpec.shadow,
          alpha: 0.80,
          life: between(7.0, 8.4),
          t: tBirth + 0.46,
          flashCol: flashWarm,
          flashPower: 0.14
        });
      }
    }

    // Family 2: 24 Dense Inner Interlocking & Counter-Curving Plumes (fills arch heart with rich overlapping color contrast!)
    for (let i = 0; i < 24; i++) {
      const xn = ((i + 0.5) / 24) * 2 - 1;
      const cSpec = palette[innerColorOrder[i % innerColorOrder.length]];
      const sx = xn * 0.58 + between(-0.025, 0.025);
      const sy = -0.04 - 0.18 * xn * xn + between(-0.04, 0.05);
      const dz = between(-18, 18);
      const origin = archPt(sx, sy, dz);

      const curlSign = i % 3 === 0 ? -Math.sign(xn || 1) : Math.sign(xn || (i % 2 ? 1 : -1));
      const vxR = curlSign * between(18, 44);
      const vyU = between(42, 68) * (1.0 - 0.16 * Math.abs(xn));
      const drag = between(0.76, 1.00);
      const grav = between(24, 34);
      const travel = between(1.45, 2.15);
      const tBirth = 12.18 + Math.abs(xn) * 0.76 + between(0.0, 0.28);

      plumes.push({
        origin,
        vel: archVec(vxR, vyU, between(-10, 10)),
        forces: [drag, grav, curlSign * between(0.8, 2.6)],
        t: tBirth,
        travel,
        life: between(7.3, 8.7),
        tail: travel + 0.4,
        width: between(30, 44),
        col: cSpec.col,
        shadow: cSpec.shadow,
        seed: rand()
      });
    }

    // Family 3: 10 Expressive Lower-Arch Curling Accent Tongues (coral/emerald/saffron hooks tucked underneath Photo 1!)
    const accentColors = [3, 5, 1, 3, 2, 0, 5, 3, 4, 1];
    for (let i = 0; i < 10; i++) {
      const xn = ((i + 0.5) / 10) * 1.48 - 0.74;
      const cSpec = palette[accentColors[i]];
      const origin = archPt(xn, -0.15 - 0.10 * xn * xn + between(-0.03, 0.03), between(-12, 12));
      const curlSign = i % 2 === 0 ? -1 : 1;
      const travel = between(1.20, 1.70);
      plumes.push({
        origin,
        vel: archVec(curlSign * between(18, 32), between(24, 38), between(-8, 8)),
        forces: [between(0.84, 1.06), between(25, 33), curlSign * 1.4],
        t: 12.50 + Math.abs(xn) * 0.65 + between(0.0, 0.28),
        travel,
        life: between(6.9, 8.3),
        tail: travel + 0.3,
        width: between(20, 30),
        col: cSpec.col,
        shadow: cSpec.shadow,
        seed: rand()
      });
    }

    // Ultra-fine varying-length gold & silver weeping rain filaments pouring straight down from under the entire rainbow arch!
    for (let j = 0; j < 500; j++) {
      const xn = between(-0.78, 0.78);
      const archBaseY = 0.04 - 0.24 * xn * xn + between(-0.14, 0.10);
      const startP = archPt(xn, archBaseY, between(-12, 12));
      const tStart = 12.42 + Math.abs(xn) * 0.66 + between(0.0, 3.65);
      const vx = between(-2.2, 2.2) + xn * 1.6;
      const vy = between(-4.8, 1.2);
      const vz = between(-1.8, 1.8);
      const forces = [between(0.46, 0.76), between(9.2, 14.5), between(0.2, 1.4)];
      const life = between(2.1, 4.2); // Varying lengths just like Photo 1!
      const tail = between(0.95, 1.95);
      const rgb = j % 3 === 0 ? rainSilver : (j % 7 === 0 ? mix(palette[j % palette.length].col, rainGold, 0.68) : rainGold);
      rainBatch.arc(startP, [vx, vy, vz], forces, tStart, life, life, tail, between(0.44, 0.74), rgb, 1.18);

      const spN = 5;
      for (let k = 0; k < spN; k++) {
        const sAge = rand() * life * 0.86;
        const q = sampleBallistic(startP, [vx, vy, vz], forces, sAge);
        rainBatch.spark(q, add(q, [between(-0.8, 1.0), -between(1.8, 4.6), 0]), tStart + sAge,
          between(0.45, 1.15), between(2.8, 4.8), k % 3 === 0 ? rainSilver : rainGold, 1.06);
      }
    }

    launchBatch.finish();
    rainBatch.finish();
    mountVolumetricPlumes(archBillows, cloudStart, cloudEnd, { fadeOut: 2.30, steps: 9, curlAmp: 0.64, renderOrder: 2 });
    mountRainbowPlumeRibbons(plumes, flashLights, cloudStart, cloudEnd, {
      fadeOut: 2.30,
      floorY: 16.0,
      flashTint: flashWarm,
      renderOrder: 2
    });

    // ---------------------------------------------------------------------
    // SPECTACLE C: 蓝色流星雨 (t = 19.8s .. 34.2s)
    //   - Strictly ZERO `overflow` in bottom 12% black bar & ZERO bottom row of white cotton puffs!
    //   - 14 upper-sky fountains with crisp lacy ice-white starburst fan crowns + ~550 ultra-fine wavy cobalt meteor curtains!
    //   - Paired feathery luminous cobalt-blue smoke ribbons hugging every curtain (smooth floorY=26 fade cleanly above hills!)
    //   - 5 staggered, small-aperture delicate low-altitude mini meteor-willows (30%-40% scale) across varied heights & X positions!
    // ---------------------------------------------------------------------
    const meteorStart = 19.8, meteorEnd = 34.2;
    const meteorLaunch = flights(meteorStart, meteorEnd, 1.05, false, 4);
    const shower = flights(meteorStart, meteorEnd, 1.05, false, 4, 24.0);
    const miniShower = flights(meteorStart, meteorEnd, 1.05, false, 4, 18.0);
    const smokeRibbons = [];
    const miniSmokeRibbons = [];
    const crownPuffs = [];

    const cobaltSmoke = theme ? mix(theme.main, theme.ember, 0.22) : color('#1262ff');
    const cobaltAdjSmoke = theme ? mix(theme.adj1 ?? theme.lightEdge, theme.main, 0.30) : color('#188cff');
    const cobaltDeep = theme ? theme.ember : color('#051a6b');
    const cobaltBright = theme ? theme.lightEdge : color('#46caff');
    const meteorAdjBright = theme ? (theme.adj1Soft ?? theme.soft) : color('#6ce6ff');
    const meteorAdj2Bright = theme ? (theme.adj2Soft ?? theme.soft) : color('#8ce8ff');
    const meteorSilk = theme ? theme.lightEdge : color('#6ce6ff');
    const meteorCore = color('#f4fdff'); // Pure crisp titanium silver-white!
    const meteorChampagne = color('#ffe088'); // Subtle warm champagne gold luxury accent!

    // 14 overlapping upper-sky fountains strictly inside visible sky (y = +0.18..+0.36, NEVER from top black bar!)
    const mothers = [
      [20.55, 162, -0.58, 0.24],
      [21.05, 146, -0.22, 0.34],
      [21.55, 178,  0.22, 0.28],
      [22.05, 166,  0.56, 0.22], // Sweeps naturally across right sky & Moon!
      [22.85, 150, -0.40, 0.30],
      [23.50, 172,  0.02, 0.26],
      [24.15, 154,  0.42, 0.30],
      [24.90, 144, -0.64, 0.21],
      [25.65, 166, -0.14, 0.33],
      [26.40, 152,  0.28, 0.25],
      [27.20, 170,  0.60, 0.20],
      [28.05, 148, -0.46, 0.28],
      [28.95, 158,  0.08, 0.30],
      [29.85, 142,  0.46, 0.24]
    ];

    for (const [mIdx, [t, d, x, y]] of mothers.entries()) {
      const point = onStage(t, d, x, y);
      shell(meteorLaunch, point, t, 1.44, meteorSilk, x, {
        scale: 0.74,
        light: cobaltBright,
        intensity: 1.85,
        decay: 0.36,
        flashSize: 16,
        flashPower: 2.6,
        frags: 24
      });

      // Crisp lacy ice-white upward-fanning starburst crown right at the fountain crest (iconic top edge of Reference Photo 2!)
      const crownN = 24;
      for (let c = 0; c < crownN; c++) {
        const cf = (c / (crownN - 1)) * 2 - 1;
        const fanAngle = Math.PI * 0.5 + cf * 1.12 + between(-0.08, 0.08);
        const fanSpd = between(15, 29);
        const cvx = Math.cos(fanAngle) * fanSpd + between(-2, 2);
        const cvy = Math.sin(fanAngle) * fanSpd * 0.88;
        const cvz = between(-6, 6);
        const cForces = [between(0.70, 0.94), between(10.5, 14.5), between(-1.8, -0.4)];
        const cLife = between(1.45, 2.20);
        shower.arc(point, [cvx, cvy, cvz], cForces, t + between(0.0, 0.06), cLife, cLife, between(0.62, 1.15), between(0.54, 0.78), meteorCore, 1.65);
      }

      // Soft luminous cobalt burst-head puff right at the upper crown
      crownPuffs.push({
        pos: point,
        vel: [between(-2.0, -0.6), between(-1.4, 0.2), between(-0.8, 0.8)],
        drag: 0.50,
        radX: between(11, 17),
        radY: between(9, 13),
        seed: rand(),
        density: 0.62,
        col: mix(cobaltSmoke, cobaltBright, 0.28),
        shadow: cobaltDeep,
        alpha: 0.48,
        life: between(3.6, 4.8),
        t,
        flashCol: meteorCore,
        flashPower: 0.92
      });

      // 38-40 razor-crisp wavy hanging meteor threads + paired feathery curling luminous cobalt smoke ribbons!
      const count = 38 + (mIdx % 2 === 0 ? 2 : 0);
      for (let j = 0; j < count; j++) {
        const frac = (j + rand() * 0.6) / count;
        const spreadAz = (frac - 0.5) * 2.15;
        const speedH = between(7, 25);
        const vx = Math.sin(spreadAz) * speedH + between(-4, 2);
        const vy = Math.cos(spreadAz) * between(2, 11) - between(2, 8);
        const vz = between(-9, 12);
        const forces = [between(0.46, 0.64), between(10.0, 13.6), between(-3.4, -0.9)];
        const life = between(3.45, 4.85);
        const tail = between(1.75, 2.65);
        // Theme mode meteor mix: ~50% theme main/bright + ~25% adjacent ice-bright + ~20% titanium silver + ~5-8% warm champagne gold!
        const rgb = theme
          ? (j % 14 === 0 ? meteorChampagne
            : j % 5 === 0 ? meteorCore
            : j % 4 === 1 ? (j % 8 === 1 ? meteorAdjBright : meteorAdj2Bright)
            : (j % 2 === 0 ? meteorSilk : cobaltBright))
          : (j % 4 === 0 ? meteorCore : (j % 2 === 0 ? meteorSilk : cobaltBright));

        // Layer 1: Razor-crisp shimmering star-silk filament with glowing ice bead tip (fades cleanly well above hills!)
        shower.arc(point, [vx, vy, vz], forces, t, life, life, tail, between(0.58, 0.88), rgb, 1.50);

        // Layer 2: Feathery curling glowing smoke ribbon hugging right behind this falling thread!
        smokeRibbons.push({
          origin: point,
          vel: [vx, vy, vz],
          forces,
          t,
          travel: life,
          life: life + between(0.95, 1.55),
          tail: tail * between(1.42, 1.82),
          width: between(11.0, 18.5),
          smokeCol: j % 4 === 0 ? cobaltAdjSmoke : (j % 3 === 0 ? mix(cobaltSmoke, cobaltBright, 0.28) : cobaltSmoke),
          glowCol: j % 3 === 0 ? meteorCore : (j % 5 === 0 ? meteorAdjBright : cobaltBright),
          seed: rand()
        });

        // Sparkling ice-blue & diamond hanging droplet beads lighting the cobalt smoke curtain from within!
        for (let k = 0; k < 16; k++) {
          const sAge = between(0.10, life * 0.86);
          const p = sampleBallistic(point, [vx, vy, vz], forces, sAge);
          const q = add(p, [between(-1.4, 0.6), -between(1.0, 3.6), between(-0.4, 0.4)]);
          shower.spark(p, q, t + sAge, between(0.45, 1.15), between(3.2, 5.4), k % 3 === 0 ? meteorCore : rgb, 1.24);
        }
      }
    }

    // Layer 3: 5 STAGGERED SMALL-APERTURE MINI METEOR-WILLOW FIREWORKS (30%-40% scale of main fountains!)
    // Varied heights & varied horizontal positions above the mountain ridge — ZERO straight line, ZERO white cotton balls!
    const miniWillows = [
      [21.85, 166, -0.58, -0.18],
      [23.70, 152,  0.16, -0.09],
      [25.45, 162, -0.22, -0.24],
      [27.25, 156,  0.55, -0.15],
      [29.10, 160, -0.44, -0.07]
    ];
    for (const [tMini, dMini, xMini, yMini] of miniWillows) {
      const mPt = onStage(tMini, dMini, xMini, yMini);
      shell(meteorLaunch, mPt, tMini, 1.12, meteorSilk, xMini, {
        scale: 0.36,
        light: cobaltBright,
        intensity: 0.92,
        decay: 0.42,
        flashSize: 10,
        flashPower: 1.55,
        frags: 10
      });

      const miniCount = 24;
      for (let j = 0; j < miniCount; j++) {
        const frac = (j + rand() * 0.55) / miniCount;
        const az = (frac - 0.5) * 2.30;
        const speedH = between(3.6, 9.8);
        const vx = Math.sin(az) * speedH + between(-1.4, 0.8);
        const vy = Math.cos(az) * between(3.5, 8.8) - between(0.5, 2.5);
        const vz = between(-4.5, 5.5);
        const mForces = [between(0.56, 0.76), between(9.6, 12.8), between(-1.8, -0.4)];
        const mLife = between(2.15, 3.05);
        const mTail = between(0.95, 1.55);
        const rgb = theme
          ? (j % 12 === 0 ? meteorChampagne : j % 4 === 0 ? meteorCore : j % 3 === 0 ? meteorAdjBright : meteorSilk)
          : (j % 4 === 0 ? meteorCore : (j % 2 === 0 ? meteorSilk : cobaltBright));

        // Ultra-slender crisp arcing star filaments (zero hazy white blobs!)
        miniShower.arc(mPt, [vx, vy, vz], mForces, tMini, mLife, mLife, mTail, between(0.44, 0.64), rgb, 1.32);

        // Whisper-thin translucent cobalt smoke veil ONLY on half the strands (low opacity 0.22 -> NEVER opaque white cotton!)
        if (j % 2 === 0) {
          miniSmokeRibbons.push({
            origin: mPt,
            vel: [vx, vy, vz],
            forces: mForces,
            t: tMini,
            travel: mLife,
            life: mLife + between(0.45, 0.85),
            tail: mTail * 1.18,
            width: between(3.6, 5.8),
            smokeCol: scaleV(cobaltSmoke, 0.65),
            glowCol: scaleV(cobaltBright, 0.48),
            seed: rand()
          });
        }

        // Delicate micro-spark beads twinkling along the mini willow arcs
        for (let k = 0; k < 6; k++) {
          const sAge = between(0.14, mLife * 0.85);
          const p = sampleBallistic(mPt, [vx, vy, vz], mForces, sAge);
          miniShower.spark(p, add(p, [between(-0.6, 0.4), -between(0.8, 2.2), 0]),
            tMini + sAge, between(0.38, 0.90), between(2.4, 4.0), k % 3 === 0 ? meteorCore : rgb, 1.05);
        }
      }
    }

    meteorLaunch.finish();
    shower.finish();
    miniShower.finish();
    mountMeteorSmokeRibbons(smokeRibbons, meteorStart, meteorEnd, 1.25, 26.0, 0.50);
    mountMeteorSmokeRibbons(miniSmokeRibbons, meteorStart, meteorEnd, 1.15, 20.0, 0.22);
    mountVolumetricPlumes(crownPuffs, meteorStart, meteorEnd, { fadeOut: 1.80, steps: 8, curlAmp: 0.58, renderOrder: 2 });
  }

  if (repertoire === 'bloom') bloomShow();
  else cloudShow();

  // Warm-compile GPU shaders on first frame while all births are in the future.
  let firstFrame = true;
  return {
    soundCues,
    update(t) {
      phase.value = t;
      for (const { object, start, end } of layers) {
        object.visible = firstFrame || (t >= start && t < end);
      }
      firstFrame = false;
    }
  };
}
