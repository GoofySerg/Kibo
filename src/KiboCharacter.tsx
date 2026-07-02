import { Float, Sparkles } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import type { KiboExpression } from "./types";

type KiboCharacterProps = {
  expression: KiboExpression;
  compact: boolean;
};

function RoundedLine({
  position,
  rotation = [0, 0, 0],
  width = 0.22,
  color = "#151411"
}: {
  position: [number, number, number];
  rotation?: [number, number, number];
  width?: number;
  color?: string;
}) {
  return (
    <group position={position} rotation={rotation}>
      <mesh>
        <boxGeometry args={[width, 0.032, 0.026]} />
        <meshStandardMaterial color={color} roughness={0.52} />
      </mesh>
      <mesh position={[-width / 2, 0, 0]}>
        <sphereGeometry args={[0.017, 14, 14]} />
        <meshStandardMaterial color={color} roughness={0.52} />
      </mesh>
      <mesh position={[width / 2, 0, 0]}>
        <sphereGeometry args={[0.017, 14, 14]} />
        <meshStandardMaterial color={color} roughness={0.52} />
      </mesh>
    </group>
  );
}

function Tear({ position, rotation = [0, 0, 0] }: { position: [number, number, number]; rotation?: [number, number, number] }) {
  return (
    <group position={position} rotation={rotation}>
      <mesh scale={[0.62, 1, 0.16]}>
        <sphereGeometry args={[0.06, 18, 18]} />
        <meshStandardMaterial color="#f0fbff" roughness={0.18} transparent opacity={0.88} />
      </mesh>
      <mesh position={[0, 0.045, 0]} rotation={[Math.PI, 0, 0]} scale={[0.48, 0.56, 0.18]}>
        <coneGeometry args={[0.055, 0.08, 18]} />
        <meshStandardMaterial color="#f0fbff" roughness={0.18} transparent opacity={0.88} />
      </mesh>
    </group>
  );
}

function Face({ expression }: { expression: KiboExpression }) {
  const face = useRef<THREE.Group>(null);
  const leftEye = useRef<THREE.Group>(null);
  const rightEye = useRef<THREE.Group>(null);
  const joyful = expression === "happy" || expression === "celebrate" || expression === "wave";
  const confused = expression === "confused";
  const thinking = expression === "thinking";
  const facepalm = expression === "facepalm";
  const screen = expression === "screen";
  const teary = confused || facepalm;

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const glancePhase = Math.floor(t / 3.1) % 4;
    const gazeX = screen ? 0.075 : glancePhase === 1 ? -0.04 : glancePhase === 2 ? 0.045 : Math.sin(t * 0.82) * 0.014;
    const gazeY = screen ? 0.018 : glancePhase === 3 ? 0.032 : Math.sin(t * 0.58) * 0.013;

    if (face.current) {
      face.current.rotation.y = screen ? 0.22 : gazeX * 2.2;
      face.current.rotation.x = gazeY * 0.9;
    }

    if (leftEye.current && rightEye.current && !joyful) {
      leftEye.current.position.x = -0.28 + gazeX;
      rightEye.current.position.x = 0.28 + gazeX;
      leftEye.current.position.y = 0.15 + gazeY;
      rightEye.current.position.y = (confused ? 0.2 : 0.15) + gazeY;
    }
  });

  return (
    <group ref={face} position={[0, 0.05, 0.93]}>
      {joyful ? (
        <>
          <RoundedLine position={[-0.28, 0.16, 0.03]} rotation={[0, 0, -0.18]} width={0.22} />
          <RoundedLine position={[0.28, 0.16, 0.03]} rotation={[0, 0, 0.18]} width={0.22} />
        </>
      ) : (
        <>
          <group ref={leftEye} position={[-0.28, 0.15, 0.03]}>
            <mesh scale={[0.92, 1.16, 0.22]}>
              <sphereGeometry args={[0.088, 28, 28]} />
              <meshStandardMaterial color="#151411" roughness={0.28} />
            </mesh>
            <mesh position={[0.026, 0.034, 0.025]} scale={[0.55, 0.55, 0.16]}>
              <sphereGeometry args={[0.032, 14, 14]} />
              <meshStandardMaterial color="#fffdfa" roughness={0.2} />
            </mesh>
          </group>
          <group ref={rightEye} position={[0.28, confused ? 0.2 : 0.15, 0.03]}>
            <mesh scale={[0.92, confused ? 0.92 : 1.16, 0.22]}>
              <sphereGeometry args={[0.088, 28, 28]} />
              <meshStandardMaterial color="#151411" roughness={0.28} />
            </mesh>
            <mesh position={[0.026, 0.034, 0.025]} scale={[0.55, 0.55, 0.16]}>
              <sphereGeometry args={[0.032, 14, 14]} />
              <meshStandardMaterial color="#fffdfa" roughness={0.2} />
            </mesh>
          </group>
        </>
      )}

      {(confused || thinking) && (
        <>
          <RoundedLine position={[-0.28, 0.34, 0.035]} rotation={[0, 0, confused ? 0.38 : -0.18]} width={0.2} />
          <RoundedLine position={[0.28, 0.34, 0.035]} rotation={[0, 0, confused ? -0.38 : 0.18]} width={0.2} />
        </>
      )}

      <mesh position={[-0.46, -0.02, 0.01]} scale={[1.35, 0.56, 0.13]}>
        <sphereGeometry args={[0.096, 24, 24]} />
        <meshStandardMaterial color="#f4b0a6" roughness={0.72} transparent opacity={0.6} />
      </mesh>
      <mesh position={[0.46, -0.02, 0.01]} scale={[1.35, 0.56, 0.13]}>
        <sphereGeometry args={[0.096, 24, 24]} />
        <meshStandardMaterial color="#f4b0a6" roughness={0.72} transparent opacity={0.6} />
      </mesh>

      {teary && (
        <>
          <Tear position={[-0.44, 0.01, 0.04]} rotation={[0, 0, -0.22]} />
          <Tear position={[0.44, -0.03, 0.04]} rotation={[0, 0, 0.16]} />
        </>
      )}

      {joyful ? (
        <group position={[0, -0.2, 0.04]}>
          <mesh scale={[0.75, 1.05, 0.16]}>
            <sphereGeometry args={[0.13, 28, 28]} />
            <meshStandardMaterial color="#1f1714" roughness={0.42} />
          </mesh>
          <mesh position={[0, -0.035, 0.018]} scale={[0.62, 0.62, 0.12]}>
            <sphereGeometry args={[0.105, 20, 20]} />
            <meshStandardMaterial color="#ee9174" roughness={0.52} />
          </mesh>
        </group>
      ) : confused || thinking || facepalm ? (
        <RoundedLine position={[0, -0.16, 0.04]} rotation={[0, 0, thinking ? 0.05 : confused ? -0.08 : 0]} width={thinking ? 0.16 : 0.22} />
      ) : (
        <mesh position={[0, -0.16, 0.04]} rotation={[0, 0, Math.PI]} scale={[0.86, 0.56, 1]}>
          <torusGeometry args={[0.18, 0.018, 10, 32, Math.PI]} />
          <meshStandardMaterial color="#151411" roughness={0.45} />
        </mesh>
      )}

      {thinking && (
        <mesh position={[0.47, 0.5, 0.04]}>
          <sphereGeometry args={[0.055, 16, 16]} />
          <meshStandardMaterial color="#f0c75e" roughness={0.35} />
        </mesh>
      )}
    </group>
  );
}

function Horn() {
  return (
    <group position={[0, 0.94, 0.05]} rotation={[0.1, 0, -0.03]}>
      <mesh>
        <coneGeometry args={[0.18, 0.46, 32]} />
        <meshStandardMaterial color="#825ff3" roughness={0.42} metalness={0.02} />
      </mesh>
      <mesh position={[0, -0.11, 0.003]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.14, 0.015, 10, 32]} />
        <meshStandardMaterial color="#825ff3" roughness={0.45} />
      </mesh>
      <mesh position={[0, 0.02, 0.003]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.095, 0.012, 10, 32]} />
        <meshStandardMaterial color="#6146b8" roughness={0.45} />
      </mesh>
    </group>
  );
}

function Creature({ expression }: { expression: KiboExpression }) {
  const group = useRef<THREE.Group>(null);
  const leftArm = useRef<THREE.Mesh>(null);
  const rightArm = useRef<THREE.Mesh>(null);
  const bodyMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: "#fffef8",
        roughness: 0.72,
        metalness: 0.01
      }),
    []
  );
  const shadeMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: "#eed7da",
        roughness: 0.82,
        transparent: true,
        opacity: 0.45
      }),
    []
  );

  useFrame(({ clock, mouse }) => {
    const t = clock.getElapsedTime();
    const body = group.current;

    if (!body) {
      return;
    }

    const excited = expression === "celebrate";
    const thinking = expression === "thinking";
    const screen = expression === "screen";
    const facepalm = expression === "facepalm";
    const wave = expression === "wave";

    body.position.y = Math.sin(t * (excited ? 3.2 : 1.7)) * 0.055;
    body.rotation.y = screen ? 0.42 + Math.sin(t * 1.3) * 0.07 : mouse.x * 0.22 + Math.sin(t * 0.55) * 0.1;
    body.rotation.z = excited ? Math.sin(t * 5.2) * 0.075 : Math.sin(t * 0.9) * 0.025;
    body.rotation.x = thinking || screen ? -0.08 : 0;

    if (leftArm.current && rightArm.current) {
      leftArm.current.rotation.z = facepalm ? -1.08 : wave ? Math.sin(t * 7) * 0.42 - 0.74 : -0.72 + Math.sin(t * 1.8) * 0.08;
      leftArm.current.rotation.y = facepalm ? -0.18 : 0.25;
      rightArm.current.rotation.z = wave ? 0.44 : 0.72 + Math.sin(t * 2.1) * 0.08;
      rightArm.current.rotation.y = screen ? -0.48 : -0.25;
    }
  });

  return (
    <group ref={group}>
      <Float speed={1.55} rotationIntensity={0.18} floatIntensity={0.2}>
        <mesh scale={[1.12, 1.02, 1]} material={bodyMaterial}>
          <sphereGeometry args={[0.9, 72, 72]} />
        </mesh>
        <mesh position={[0, -0.42, 0.05]} scale={[1.02, 0.5, 0.9]} material={shadeMaterial}>
          <sphereGeometry args={[0.72, 48, 48]} />
        </mesh>
        <mesh position={[-0.45, -0.76, 0.1]} scale={[1.05, 0.72, 0.74]} material={bodyMaterial}>
          <sphereGeometry args={[0.22, 28, 28]} />
        </mesh>
        <mesh position={[0, -0.81, 0.12]} scale={[1.2, 0.62, 0.74]} material={bodyMaterial}>
          <sphereGeometry args={[0.24, 28, 28]} />
        </mesh>
        <mesh position={[0.45, -0.76, 0.1]} scale={[1.05, 0.72, 0.74]} material={bodyMaterial}>
          <sphereGeometry args={[0.22, 28, 28]} />
        </mesh>
        <Horn />
        <mesh ref={leftArm} position={[-0.86, -0.08, 0.08]} rotation={[0.05, 0.25, -0.72]} scale={[0.78, 1.22, 0.58]} material={bodyMaterial}>
          <sphereGeometry args={[0.25, 32, 32]} />
        </mesh>
        <mesh ref={rightArm} position={[0.86, -0.08, 0.08]} rotation={[0.05, -0.25, 0.72]} scale={[0.78, 1.22, 0.58]} material={bodyMaterial}>
          <sphereGeometry args={[0.25, 32, 32]} />
        </mesh>
        <Face expression={expression} />
        {expression === "celebrate" && (
          <Sparkles count={20} scale={[2.4, 2.1, 1.2]} size={4} speed={0.42} color="#f0c75e" />
        )}
      </Float>
    </group>
  );
}


export default function KiboCharacter({ expression, compact }: KiboCharacterProps) {
  return (
    <Canvas camera={{ position: [0, 0, 5.15], fov: compact ? 33 : 30 }} dpr={[1, 2]} gl={{ alpha: true, antialias: true }}>
      <ambientLight intensity={1.45} />
      <directionalLight position={[2.8, 3.8, 4]} intensity={2.15} />
      <pointLight position={[-3, -2, 3]} color="#f7dedf" intensity={1.25} />
      <Creature expression={expression} />
    </Canvas>
  );
}
