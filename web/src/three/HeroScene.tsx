import { MeshDistortMaterial, Sparkles } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import * as THREE from "three";

/**
 * The hero tells Earshot's core story as a loop:
 * a caller (ember) makes an identity claim, the guardian's halo (gold) notices,
 * a verification pulse travels to the real family member (sage), they deny it,
 * and the halo closes around the protected person (paper).
 */
export const PHASES = ["call", "notice", "verify", "denied", "protect"] as const;
export type Phase = (typeof PHASES)[number];
const BOUNDS = [0, 3.6, 5.6, 9.2, 11.6, 14.5];
export const LOOP = BOUNDS[BOUNDS.length - 1]!;

function phaseAt(t: number): { phase: Phase; local: number } {
  const x = t % LOOP;
  for (let i = 0; i < PHASES.length; i++) {
    if (x < BOUNDS[i + 1]!) return { phase: PHASES[i]!, local: (x - BOUNDS[i]!) / (BOUNDS[i + 1]! - BOUNDS[i]!) };
  }
  return { phase: "protect", local: 1 };
}

const C = {
  paper: new THREE.Color("#f3ede2"),
  halo: new THREE.Color("#e9c46a"),
  ember: new THREE.Color("#f2542d"),
  sage: new THREE.Color("#8fc28f"),
  dim: new THREE.Color("#3a332a"),
};

const CALLER = new THREE.Vector3(-2.3, 1.1, -0.6);
const CENTER = new THREE.Vector3(0.3, -0.15, 0);
const FAMILY = new THREE.Vector3(2.3, 1.45, -1.4);

function Scene({ onPhase, reduced }: { onPhase: (p: Phase) => void; reduced: boolean }) {
  const t0 = useRef<number | null>(null);
  const last = useRef<Phase | null>(null);
  const group = useRef<THREE.Group>(null);
  const callerMat = useRef<THREE.MeshStandardMaterial>(null);
  const caller = useRef<THREE.Mesh>(null);
  const centerMat = useRef<ComponentRef<typeof MeshDistortMaterial>>(null);
  const halo = useRef<THREE.Mesh>(null);
  const haloMat = useRef<THREE.MeshBasicMaterial>(null);
  const halo2 = useRef<THREE.Mesh>(null);
  const familyMat = useRef<THREE.MeshStandardMaterial>(null);
  const family = useRef<THREE.Mesh>(null);
  const waves = useRef<THREE.Mesh[]>([]);
  const pulses = useRef<THREE.Mesh[]>([]);
  const arcMat = useRef<THREE.LineBasicMaterial>(null);
  const { pointer, viewport } = useThree();
  const wide = viewport.aspect > 1.1;

  const curve = useMemo(() => new THREE.QuadraticBezierCurve3(CENTER.clone(), new THREE.Vector3(1.4, 2.7, -0.4), FAMILY.clone()), []);
  const arcGeom = useMemo(() => new THREE.BufferGeometry().setFromPoints(curve.getPoints(64)), [curve]);
  const arcLine = useMemo(() => new THREE.Line(arcGeom, new THREE.LineBasicMaterial({ color: C.halo, transparent: true, opacity: 0.15 })), [arcGeom]);

  useEffect(() => {
    arcMat.current = arcLine.material as THREE.LineBasicMaterial;
  }, [arcLine]);

  useFrame((state, dt) => {
    if (t0.current === null) t0.current = state.clock.elapsedTime;
    const t = reduced ? BOUNDS[3]! + 1 : state.clock.elapsedTime - t0.current;
    const { phase, local } = phaseAt(t);
    if (phase !== last.current) {
      last.current = phase;
      onPhase(phase);
    }

    // gentle parallax
    if (group.current) {
      group.current.rotation.y = THREE.MathUtils.damp(group.current.rotation.y, pointer.x * 0.18, 2.5, dt);
      group.current.rotation.x = THREE.MathUtils.damp(group.current.rotation.x, -pointer.y * 0.1, 2.5, dt);
    }

    const speaking = phase === "call" || phase === "notice";
    const exposed = phase === "denied" || phase === "protect";

    // caller orb
    if (caller.current && callerMat.current) {
      const target = phase === "protect" ? 0.55 : 1;
      const s = THREE.MathUtils.damp(caller.current.scale.x, target * (1 + (speaking ? Math.sin(t * 9) * 0.04 : 0)), 4, dt);
      caller.current.scale.setScalar(s);
      callerMat.current.emissiveIntensity = THREE.MathUtils.damp(
        callerMat.current.emissiveIntensity,
        phase === "denied" ? 1.6 + Math.sin(t * 14) * 0.5 : phase === "protect" ? 0.2 : 0.75,
        5,
        dt,
      );
      callerMat.current.opacity = THREE.MathUtils.damp(callerMat.current.opacity, phase === "protect" ? 0.35 : 1, 3, dt);
    }

    // sound waves from caller towards the centre
    waves.current.forEach((w, i) => {
      if (!w) return;
      const k = ((t * 0.55 + i / waves.current.length) % 1) as number;
      const active = speaking ? 1 : 0;
      w.position.lerpVectors(CALLER, CENTER, k * 0.82);
      w.scale.setScalar(0.25 + k * 0.9);
      (w.material as THREE.MeshBasicMaterial).opacity = active * Math.sin(k * Math.PI) * 0.55;
    });

    // protected person: listens, distortion follows the voice
    if (centerMat.current) {
      centerMat.current.distort = THREE.MathUtils.damp(centerMat.current.distort, speaking ? 0.34 : exposed ? 0.18 : 0.24, 3, dt);
    }

    // guardian halo
    const haloOn = phase === "call" ? 0.25 : phase === "notice" ? 0.25 + local * 0.75 : 1;
    if (halo.current && haloMat.current && halo2.current) {
      halo.current.rotation.z += dt * (phase === "notice" ? 1.4 : 0.35);
      halo2.current.rotation.z -= dt * 0.22;
      haloMat.current.opacity = THREE.MathUtils.damp(haloMat.current.opacity, haloOn * (phase === "protect" ? 1 : 0.85), 4, dt);
      const hs = phase === "protect" ? 1.06 + Math.sin(t * 2.2) * 0.02 : 1.18;
      halo.current.scale.setScalar(THREE.MathUtils.damp(halo.current.scale.x, hs, 3, dt));
      (halo2.current.material as THREE.MeshBasicMaterial).opacity = haloOn * 0.28;
    }

    // verification pulses along the arc
    const verifying = phase === "verify";
    pulses.current.forEach((p, i) => {
      if (!p) return;
      const k = (local * 1.25 - i * 0.07) % 1;
      const visible = verifying && k > 0 && k < 1;
      curve.getPoint(Math.max(0, Math.min(1, k)), p.position);
      (p.material as THREE.MeshBasicMaterial).opacity = visible ? 0.95 - i * 0.12 : 0;
    });
    if (arcMat.current) arcMat.current.opacity = THREE.MathUtils.damp(arcMat.current.opacity, verifying ? 0.55 : exposed ? 0.3 : 0.08, 4, dt);
    if (arcMat.current) arcMat.current.color.lerp(exposed ? C.sage : C.halo, 0.08);

    // family orb lights up when it answers
    if (family.current && familyMat.current) {
      const on = exposed ? 1 : verifying ? local * 0.4 : 0;
      familyMat.current.emissiveIntensity = THREE.MathUtils.damp(familyMat.current.emissiveIntensity, 0.12 + on * 1.4, 4, dt);
      family.current.scale.setScalar(THREE.MathUtils.damp(family.current.scale.x, 0.62 + on * 0.18 + (phase === "denied" ? Math.sin(t * 8) * 0.03 : 0), 4, dt));
    }
  });

  return (
    <group position={wide ? [viewport.width * 0.27, -0.05, 0] : [0.2, -viewport.height * 0.2, 0]} scale={wide ? 0.82 : 0.52}>
    <group ref={group}>
      <ambientLight intensity={0.25} />
      <pointLight position={[2, 3, 4]} intensity={40} color="#ffe2b0" />
      <pointLight position={[-4, -1, 2]} intensity={18} color="#ff7a55" />

      {/* caller */}
      <mesh ref={caller} position={CALLER}>
        <sphereGeometry args={[0.62, 64, 64]} />
        <meshStandardMaterial ref={callerMat} color="#2a0f08" emissive={C.ember} emissiveIntensity={0.75} roughness={0.35} transparent />
      </mesh>
      {Array.from({ length: 5 }).map((_, i) => (
        <mesh
          key={i}
          ref={(m) => {
            if (m) waves.current[i] = m;
          }}
          rotation={[0, Math.PI / 2.4, 0]}
        >
          <torusGeometry args={[0.6, 0.012, 8, 96]} />
          <meshBasicMaterial color={C.ember} transparent opacity={0} depthWrite={false} />
        </mesh>
      ))}

      {/* protected person */}
      <mesh position={CENTER}>
        <icosahedronGeometry args={[1, 24]} />
        <MeshDistortMaterial ref={centerMat} color={C.paper} roughness={0.28} metalness={0.05} distort={0.24} speed={2.2} />
      </mesh>

      {/* guardian halo */}
      <mesh ref={halo} position={CENTER} rotation={[Math.PI / 2.25, 0.2, 0]}>
        <torusGeometry args={[1.62, 0.022, 16, 200, Math.PI * 1.72]} />
        <meshBasicMaterial ref={haloMat} color={C.halo} transparent opacity={0.2} toneMapped={false} />
      </mesh>
      <mesh ref={halo2} position={CENTER} rotation={[Math.PI / 2.1, -0.15, 0]}>
        <torusGeometry args={[1.86, 0.006, 8, 200]} />
        <meshBasicMaterial color={C.halo} transparent opacity={0.1} toneMapped={false} />
      </mesh>

      {/* verification arc */}
      <primitive object={arcLine} />
      {Array.from({ length: 6 }).map((_, i) => (
        <mesh
          key={i}
          ref={(m) => {
            if (m) pulses.current[i] = m;
          }}
        >
          <sphereGeometry args={[0.055 - i * 0.006, 16, 16]} />
          <meshBasicMaterial color={C.halo} transparent opacity={0} toneMapped={false} />
        </mesh>
      ))}

      {/* family */}
      <mesh ref={family} position={FAMILY} scale={0.62}>
        <sphereGeometry args={[0.62, 48, 48]} />
        <meshStandardMaterial ref={familyMat} color="#0f1a10" emissive={C.sage} emissiveIntensity={0.12} roughness={0.4} />
      </mesh>

      <Sparkles count={70} scale={[11, 6, 5]} size={1.6} speed={0.25} opacity={0.35} color="#e9c46a" />
    </group>
    </group>
  );
}

export default function HeroScene({ onPhase }: { onPhase: (p: Phase) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  const reduced = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(Boolean(e?.isIntersecting)), { threshold: 0.02 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={wrap} className="hero-canvas" aria-hidden>
      <Canvas
        dpr={[1, 1.75]}
        camera={{ position: [0, 0.4, 7.2], fov: 42 }}
        frameloop={visible ? "always" : "never"}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      >
        <Scene onPhase={onPhase} reduced={reduced} />
      </Canvas>
    </div>
  );
}
