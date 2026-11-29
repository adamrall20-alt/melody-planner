import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import {
  VRMAnimationLoaderPlugin,
  createVRMAnimationClip,
  type VRMAnimation,
} from '@pixiv/three-vrm-animation';
import { companionSounds } from '@/lib/companionSounds';
import { prepareMelody } from '@/lib/prepareMelody';
import { createDesktopMelodyHitTest } from './desktopMelodyHitTest';
import type {
  CompanionConfig,
  CompanionEnergy,
  CompanionGlobalEvent,
} from '@/types/electron';

export type CompanionAnimState = 'idle' | 'walk' | 'sit' | 'wave' | 'dance';

const ANIM_STATES: readonly CompanionAnimState[] = ['idle', 'walk', 'sit', 'wave', 'dance'];
const CROSSFADE_SEC = 0.35;

interface FloatingParticle {
  id: number;
  symbol: string;
  color: string;
  leftPct: number;
  topPct: number;
}

interface SpeechBubble {
  id: number;
  text: string;
}

const EXCLAMATIONS = {
  poke: ['Hehe!', 'Ooh!', 'Nya?', '♪', '(≧◡≦)', 'Hey!'],
  pet: ['♡', 'Hehe~', '(´∀`)♡', 'Mmm~', '♪'],
  clickNear: ['!', 'Ooh!', '?!'],
  clickInspect: ['Ooh?', '?', 'Hmm~', 'o_o'],
  drag: ['Whoa!', '(>_<)', 'Wheee!'],
  drop: ['Whew!', 'Ta-da!', '♪', '(•ᴗ•)'],
  dance: ['♪', '♫', '(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧', 'Yay!'],
  wave: ['o/', 'Hi!', '♪', '(・∀・)ノ'],
  typing: ['(ง •̀_•́)ง', 'Go!', '♪', '✦'],
  sit: ['♪', 'Mmm~', '(•ᴗ•)'],
  celebrate: ['Yay!', '✦', '(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧', 'Woohoo!'],
};

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function getFloorY(workArea: { y: number; height: number }, winH: number): number {
  return workArea.y + workArea.height - winH;
}

export function DesktopMelody() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [bubble, setBubble] = useState<SpeechBubble | null>(null);
  const [particles, setParticles] = useState<FloatingParticle[]>([]);
  const [loading, setLoading] = useState(true);

  const bubbleTimerRef = useRef<number | null>(null);
  const particleIdRef = useRef(1);
  const bubbleIdRef = useRef(1);

  const configRef = useRef<CompanionConfig>({
    energy: 'lively',
    size: 'medium',
    soundEnabled: true,
    accessibilityTrusted: false,
  });

  const posRef = useRef({ x: 900, y: 600 });
  const winSizeRef = useRef({ width: 250, height: 300 });
  const workAreaRef = useRef({ x: 0, y: 25, width: 1440, height: 875 });
  const cursorScreenRef = useRef({ x: 720, y: 450 });

  const stateRef = useRef<CompanionAnimState>('idle');
  const stateStartRef = useRef<number>(performance.now());
  const stateDurationRef = useRef<number>(6000);
  const nextAutoDecisionRef = useRef<number>(performance.now() + 8000);
  const lastUserActivityRef = useRef<number>(performance.now());
  const lastReactionAtRef = useRef<number>(0);

  const playAnimRef = useRef<((next: CompanionAnimState, speed?: number) => void) | null>(null);
  const moveTargetRef = useRef<{
    x: number;
    fast?: boolean;
    onArrive?: () => void;
  } | null>(null);
  const facingYawRef = useRef<number>(0);
  const targetYawRef = useRef<number>(0);
  const dragTiltRef = useRef<number>(0);
  const fallVelocityYRef = useRef<number>(0);
  const isFallingRef = useRef<boolean>(false);

  // Dragging & petting refs
  const isPointerDownRef = useRef(false);
  const isDraggingRef = useRef(false);
  const dragStartScreenRef = useRef({ x: 0, y: 0 });
  const dragStartWinRef = useRef({ x: 0, y: 0 });
  const lastDragXRef = useRef(0);
  const ignoreMouseRef = useRef<boolean | null>(null);

  // Head-rub petting detection
  const lastRubXRef = useRef<number | null>(null);
  const lastRubDirRef = useRef<number>(0);
  const rubScoreRef = useRef<number>(0);
  const lastRubTimeRef = useRef<number>(0);

  const showBubble = useCallback((text: string, durationMs = 2400) => {
    const id = ++bubbleIdRef.current;
    setBubble({ id, text });
    if (bubbleTimerRef.current) {
      window.clearTimeout(bubbleTimerRef.current);
    }
    bubbleTimerRef.current = window.setTimeout(() => {
      setBubble((curr) => (curr && curr.id === id ? null : curr));
    }, durationMs);
  }, []);

  const spawnParticles = useCallback((symbol: string, color: string, count = 3) => {
    const created: FloatingParticle[] = [];
    for (let i = 0; i < count; i += 1) {
      created.push({
        id: ++particleIdRef.current,
        symbol,
        color,
        leftPct: 30 + Math.random() * 40,
        topPct: 16 + Math.random() * 26,
      });
    }
    setParticles((prev) => [...prev.slice(-10), ...created]);
    window.setTimeout(() => {
      const ids = new Set(created.map((p) => p.id));
      setParticles((prev) => prev.filter((p) => !ids.has(p.id)));
    }, 1350);
  }, []);

  const enterState = useCallback(
    (
      next: CompanionAnimState,
      durationMs: number,
      opts?: {
        bubbleText?: string;
        particle?: { symbol: string; color: string; count?: number };
        sfx?: Parameters<typeof companionSounds.play>[0];
        target?: { x: number; fast?: boolean; onArrive?: () => void } | null;
        animSpeed?: number;
      }
    ) => {
      stateRef.current = next;
      stateStartRef.current = performance.now();
      stateDurationRef.current = durationMs;
      playAnimRef.current?.(next, opts?.animSpeed ?? 1);

      if (opts && 'target' in opts) {
        moveTargetRef.current = opts.target ?? null;
      } else if (next !== 'walk') {
        moveTargetRef.current = null;
      }
      if (opts?.bubbleText) {
        showBubble(opts.bubbleText, Math.min(2800, Math.max(1500, durationMs)));
      }
      if (opts?.particle) {
        spawnParticles(opts.particle.symbol, opts.particle.color, opts.particle.count ?? 3);
      }
      if (opts?.sfx) {
        companionSounds.play(opts.sfx);
      }
    },
    [showBubble, spawnParticles]
  );

  const scheduleNextDecision = useCallback((energy: CompanionEnergy) => {
    const now = performance.now();
    if (energy === 'lively') {
      nextAutoDecisionRef.current = now + 9000 + Math.random() * 13000;
    } else if (energy === 'calm') {
      nextAutoDecisionRef.current = now + 18000 + Math.random() * 20000;
    } else {
      nextAutoDecisionRef.current = now + 22000 + Math.random() * 24000;
    }
  }, []);

  const startWalkTo = useCallback(
    (targetX: number, fast = false, onArrive?: () => void) => {
      const wa = workAreaRef.current;
      const ws = winSizeRef.current;
      const clampedX = Math.max(wa.x + 8, Math.min(wa.x + wa.width - ws.width - 8, targetX));
      enterState('walk', 14000, {
        animSpeed: fast ? 1.35 : 1.0,
        target: { x: clampedX, fast, onArrive },
      });
    },
    [enterState]
  );

  // Subscribe to global Electron events
  useEffect(() => {
    const bridge = window.melodyDesktop;
    if (!bridge) return;

    void bridge.getScreenState().then((st) => {
      posRef.current = { x: st.windowX, y: st.windowY };
      winSizeRef.current = { width: st.windowWidth, height: st.windowHeight };
      workAreaRef.current = st.workArea;
      cursorScreenRef.current = st.cursor;
    });

    void bridge.getCompanionConfig().then((cfg) => {
      configRef.current = cfg;
      companionSounds.setEnabled(cfg.soundEnabled);
    });

    const handleGlobalEvent = (ev: CompanionGlobalEvent) => {
      const now = performance.now();

      if (ev.type === 'config') {
        configRef.current = ev.config;
        companionSounds.setEnabled(ev.config.soundEnabled);
        return;
      }

      if (ev.type === 'cursor') {
        const moved =
          Math.abs(ev.x - cursorScreenRef.current.x) > 3 ||
          Math.abs(ev.y - cursorScreenRef.current.y) > 3;
        if (moved) {
          lastUserActivityRef.current = now;
        }
        cursorScreenRef.current = { x: ev.x, y: ev.y };
        const oldArea = workAreaRef.current;
        const sizeChanged =
          ev.windowWidth !== winSizeRef.current.width || ev.windowHeight !== winSizeRef.current.height;
        const areaChanged =
          oldArea.x !== ev.workArea.x || oldArea.y !== ev.workArea.y ||
          oldArea.width !== ev.workArea.width || oldArea.height !== ev.workArea.height;
        winSizeRef.current = { width: ev.windowWidth, height: ev.windowHeight };
        workAreaRef.current = ev.workArea;
        // Cursor samples can contain bounds from before the renderer's last move.
        if ((sizeChanged || areaChanged) && !isDraggingRef.current) {
          posRef.current.x = ev.windowX;
          posRef.current.y = ev.windowY;
        }
        return;
      }

      if (ev.type === 'command') {
        lastUserActivityRef.current = now;
        switch (ev.action) {
          case 'dance':
            enterState('dance', 5500, {
              bubbleText: pick(EXCLAMATIONS.dance),
              particle: { symbol: '♪', color: '#f472b6', count: 4 },
              sfx: 'happy',
            });
            break;
          case 'wave':
            enterState('wave', 3400, {
              bubbleText: pick(EXCLAMATIONS.wave),
              particle: { symbol: '✦', color: '#38bdf8', count: 3 },
              sfx: 'pop',
            });
            break;
          case 'sit':
          case 'nap':
            enterState('sit', 20000, {
              bubbleText: pick(EXCLAMATIONS.sit),
              sfx: 'pop',
            });
            break;
          case 'come-here': {
            const c = cursorScreenRef.current;
            const ws = winSizeRef.current;
            showBubble('Coming! ♪', 1800);
            companionSounds.play('pop');
            startWalkTo(c.x - ws.width * 0.5, true, () => {
              enterState('wave', 2800, {
                bubbleText: pick(EXCLAMATIONS.wave),
                particle: { symbol: '✦', color: '#38bdf8', count: 3 },
                sfx: 'happy',
              });
            });
            break;
          }
          case 'wake':
            enterState('idle', 5000, { bubbleText: 'Ooh!', sfx: 'pop' });
            break;
        }
        return;
      }

      if (ev.type === 'planner-event') {
        lastUserActivityRef.current = now;
        if (ev.kind === 'celebrate') {
          enterState('dance', 5000, {
            bubbleText: pick(EXCLAMATIONS.celebrate),
            particle: { symbol: '✦', color: '#fbbf24', count: 6 },
            sfx: 'cheer',
          });
        } else if (ev.kind === 'focus') {
          enterState('wave', 2800, {
            bubbleText: '(ง •̀_•́)ง',
            particle: { symbol: '♪', color: '#34d399', count: 3 },
            sfx: 'happy',
          });
        } else if (ev.kind === 'relax') {
          enterState('sit', 14000, { bubbleText: 'Mmm~', sfx: 'pop' });
        }
        return;
      }

      if (isDraggingRef.current) return;

      if (ev.type === 'click') {
        lastUserActivityRef.current = now;
        const centerX = posRef.current.x + winSizeRef.current.width * 0.5;
        const centerY = posRef.current.y + winSizeRef.current.height * 0.5;
        const dist = Math.hypot(ev.x - centerX, ev.y - centerY);

        if (dist < winSizeRef.current.width * 0.36) return;
        if (now - lastReactionAtRef.current < 2600) return;

        const energy = configRef.current.energy;
        if (dist < 260) {
          lastReactionAtRef.current = now;
          enterState('wave', 2200, {
            bubbleText: pick(EXCLAMATIONS.clickNear),
            particle: { symbol: '!', color: '#fb7185', count: 2 },
            sfx: 'startle',
          });
        } else {
          const inspectChance = energy === 'lively' ? 0.22 : energy === 'calm' ? 0.08 : 0.03;
          const roll = Math.random();
          if (roll < inspectChance) {
            lastReactionAtRef.current = now;
            const ws = winSizeRef.current;
            showBubble(pick(EXCLAMATIONS.clickInspect), 1600);
            companionSounds.play('pop');
            // Walk horizontally along the bottom edge to stand beneath where you clicked
            startWalkTo(ev.x - ws.width * 0.5, false, () => {
              enterState('wave', 2400, {
                bubbleText: 'Ooh!',
                particle: { symbol: '✦', color: '#38bdf8', count: 2 },
              });
            });
          } else if (roll < inspectChance + 0.25 && stateRef.current === 'idle') {
            lastReactionAtRef.current = now;
            showBubble(pick(EXCLAMATIONS.clickInspect), 1400);
            spawnParticles('?', '#38bdf8', 1);
          }
        }
        return;
      }

      if (ev.type === 'typing') {
        lastUserActivityRef.current = now;
        if (now - lastReactionAtRef.current < 9000) return;
        if (configRef.current.energy === 'sleepy' && Math.random() > 0.3) return;

        lastReactionAtRef.current = now;
        enterState('dance', 3400, {
          bubbleText: pick(EXCLAMATIONS.typing),
          particle: { symbol: '♪', color: '#34d399', count: 3 },
          sfx: 'pop',
        });
        return;
      }

      if (ev.type === 'active-app') {
        lastUserActivityRef.current = now;
        if (now - lastReactionAtRef.current < 7000) return;

        const combined = `${ev.appName} ${ev.windowTitle}`.toLowerCase();
        if (combined.includes('melody planner') || combined.includes('electron')) return;

        lastReactionAtRef.current = now;
        if (/(spotify|music|youtube|netflix|twitch|vlc)/.test(combined)) {
          enterState('dance', 4400, {
            bubbleText: '♫',
            particle: { symbol: '♪', color: '#f472b6', count: 3 },
            sfx: 'happy',
          });
        } else if (/(code|cursor|xcode|terminal|iterm|warp|antigravity|intellij|zed)/.test(combined)) {
          enterState('wave', 2600, {
            bubbleText: '(•̀ᴗ•́)و',
            particle: { symbol: '✦', color: '#38bdf8', count: 2 },
            sfx: 'pop',
          });
        } else if (/(roblox|steam|minecraft|league|valorant|game)/.test(combined)) {
          enterState('dance', 3800, {
            bubbleText: '(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧',
            particle: { symbol: '✦', color: '#fbbf24', count: 4 },
            sfx: 'cheer',
          });
        } else if (/(discord|slack|messages|telegram|whatsapp)/.test(combined)) {
          enterState('wave', 2400, {
            bubbleText: 'o/',
            particle: { symbol: '♥', color: '#f472b6', count: 2 },
            sfx: 'pop',
          });
        }
      }
    };

    const unsubscribe = bridge.onGlobalEvent(handleGlobalEvent);
    return () => {
      unsubscribe();
    };
  }, [enterState, showBubble, spawnParticles, startWalkTo]);

  // Main Three.js + VRM + VRMA AnimationMixer loop
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const params = new URLSearchParams(window.location.search);
    const previewAnim = params.get('previewAnim') as CompanionAnimState | null;
    const previewTime = params.has('previewTime') ? Number(params.get('previewTime')) : null;
    const previewYaw = params.has('previewYaw') ? Number(params.get('previewYaw')) : 0;

    const width = container.clientWidth || 250;
    const height = container.clientHeight || 300;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 20);
    camera.position.set(0, 0.94, 3.15);
    camera.lookAt(0, 0.88, 0);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      premultipliedAlpha: false,
    });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    container.appendChild(renderer.domElement);

    const ambient = new THREE.AmbientLight(0xffffff, 1.0);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xfff4e4, 1.35);
    keyLight.position.set(1.6, 2.6, 2.2);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xbbe6f7, 0.8);
    rimLight.position.set(-1.8, 1.9, -1.4);
    scene.add(rimLight);

    const fillLight = new THREE.PointLight(0xfde68a, 0.3, 6);
    fillLight.position.set(0, 1.0, 1.8);
    scene.add(fillLight);

    const lookAtTarget = new THREE.Object3D();
    lookAtTarget.position.set(0, 1.45, 2.0);
    scene.add(lookAtTarget);

    let currentVrm: VRM | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let activeAction: THREE.AnimationAction | null = null;
    const actionsByState = new Map<CompanionAnimState, THREE.AnimationAction>();
    const fadingActions = new Map<THREE.AnimationAction, number>();
    let disposed = false;
    let ready = false;
    const stillPreview = Boolean(previewAnim && previewTime !== null && Number.isFinite(previewTime));
    let head: THREE.Object3D | null = null;
    let neck: THREE.Object3D | null = null;
    const headPose = new THREE.Quaternion();
    const neckPose = new THREE.Quaternion();

    const raycaster = new THREE.Raycaster();
    const ndcPointer = new THREE.Vector2();
    let hitsBody: ((ray: THREE.Ray) => boolean) | null = null;

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    loader.register((parser) => new VRMAnimationLoaderPlugin(parser));

    const playAnimation = (nextState: CompanionAnimState, speed = 1) => {
      const nextAction = actionsByState.get(nextState) ?? actionsByState.get('idle') ?? null;
      if (!nextAction || !mixer) return;

      if (activeAction === nextAction) {
        nextAction.setEffectiveTimeScale(speed);
        return;
      }

      fadingActions.delete(nextAction);
      nextAction.reset();
      nextAction.setEffectiveTimeScale(speed);
      nextAction.setEffectiveWeight(1);
      nextAction.play();

      if (activeAction) {
        activeAction.crossFadeTo(nextAction, CROSSFADE_SEC);
        fadingActions.set(activeAction, mixer.time + CROSSFADE_SEC);
      } else {
        nextAction.fadeIn(0.2);
      }
      activeAction = nextAction;
    };

    playAnimRef.current = playAnimation;

    const loadAllVrma = async (vrm: VRM) => {
      mixer = new THREE.AnimationMixer(vrm.scene);

      await Promise.all(
        ANIM_STATES.map(async (animName) => {
          try {
            const gltf = await loader.loadAsync(`/animations/${animName}.vrma`);
            if (disposed) return;
            const vrmAnimations = gltf.userData.vrmAnimations as VRMAnimation[] | undefined;
            if (!vrmAnimations || vrmAnimations.length === 0 || !mixer) return;
            const clip = createVRMAnimationClip(vrmAnimations[0], vrm);
            const action = mixer.clipAction(clip);
            action.loop = THREE.LoopRepeat;
            actionsByState.set(animName, action);
          } catch (err) {
            console.warn(`Could not load /animations/${animName}.vrma:`, err);
          }
        })
      );

      if (disposed) return;
      if (previewAnim && actionsByState.has(previewAnim)) {
        const action = actionsByState.get(previewAnim)!;
        action.reset();
        action.setEffectiveWeight(1);
        action.play();
        activeAction = action;
        stateRef.current = previewAnim;
        if (previewTime !== null && Number.isFinite(previewTime)) {
          mixer.setTime(previewTime);
          action.paused = true;
        }
        vrm.scene.rotation.y = previewYaw;
        vrm.update(0.016);
      } else {
        enterState('wave', 2800, {
          bubbleText: 'Hi! ♪',
          particle: { symbol: '✦', color: '#38bdf8', count: 3 },
          sfx: 'happy',
        });
      }
      ready = true;
      setLoading(false);
      if (stillPreview) renderer.render(scene, camera);
      else startRendering();
    };

    loader.load(
      '/models/Melody.vrm',
      (gltf) => {
        if (disposed) {
          VRMUtils.deepDispose(gltf.scene);
          return;
        }
        const vrm = gltf.userData.vrm as VRM;
        prepareMelody(vrm);

        if (vrm.lookAt) {
          vrm.lookAt.target = lookAtTarget;
        }

        scene.add(vrm.scene);
        currentVrm = vrm;
        hitsBody = createDesktopMelodyHitTest(vrm);
        head = vrm.humanoid.getNormalizedBoneNode('head');
        neck = vrm.humanoid.getNormalizedBoneNode('neck');
        if (head) headPose.copy(head.quaternion);
        if (neck) neckPose.copy(neck.quaternion);
        void loadAllVrma(vrm);
      },
      undefined,
      (err) => {
        if (disposed) return;
        console.error('Failed to load Melody.vrm in desktop companion:', err);
        setLoading(false);
      }
    );

    const checkHitMelody = (clientX: number, clientY: number): boolean => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const nx = (clientX - rect.left) / rect.width;
      const ny = (clientY - rect.top) / rect.height;
      if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return false;
      if (!hitsBody || (nx > 0.25 && nx < 0.75 && ny > 0.22 && ny < 0.94)) return true;
      ndcPointer.set(nx * 2 - 1, 1 - ny * 2);
      raycaster.setFromCamera(ndcPointer, camera);
      return hitsBody(raycaster.ray);
    };

    const setClickThrough = (ignore: boolean) => {
      if (ignoreMouseRef.current === ignore) return;
      ignoreMouseRef.current = ignore;
      window.melodyDesktop?.setIgnoreMouseEvents(ignore);
    };

    let pendingHover: PointerEvent | null = null;
    let positionDirty = false;
    let lastSentX = NaN;
    let lastSentY = NaN;

    const flushPosition = () => {
      if (!positionDirty) return;
      positionDirty = false;
      const x = Math.round(posRef.current.x);
      const y = Math.round(posRef.current.y);
      if (x === lastSentX && y === lastSentY) return;
      lastSentX = x;
      lastSentY = y;
      window.melodyDesktop?.setWindowPosition(x, y);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (previewAnim) return;

      if (isPointerDownRef.current && !isDraggingRef.current) {
        const moved = Math.hypot(
          e.screenX - dragStartScreenRef.current.x,
          e.screenY - dragStartScreenRef.current.y
        );
        if (moved <= 5) return;

        isDraggingRef.current = true;
        isFallingRef.current = false;
        fallVelocityYRef.current = 0;
        setClickThrough(false);
        enterState('sit', 60000, {
          bubbleText: pick(EXCLAMATIONS.drag),
          sfx: 'pickup',
        });
      }

      if (isDraggingRef.current) {
        const dx = e.screenX - dragStartScreenRef.current.x;
        const dy = e.screenY - dragStartScreenRef.current.y;
        const wa = workAreaRef.current;
        const ws = winSizeRef.current;
        const floorY = getFloorY(wa, ws.height);
        const nextX = Math.max(wa.x, Math.min(wa.x + wa.width - ws.width, dragStartWinRef.current.x + dx));
        const nextY = Math.max(wa.y, Math.min(floorY, dragStartWinRef.current.y + dy));
        dragTiltRef.current = THREE.MathUtils.clamp(
          (e.screenX - lastDragXRef.current) * 0.035,
          -0.35,
          0.35
        );
        lastDragXRef.current = e.screenX;
        posRef.current.x = nextX;
        posRef.current.y = nextY;
        positionDirty = true;
        return;
      }

      pendingHover = e;
    };

    const updateHover = (e: PointerEvent) => {
      const overMelody = checkHitMelody(e.clientX, e.clientY);
      setClickThrough(!overMelody);

      // Head-rub petting detection on upper portion of Melody
      if (overMelody && !isDraggingRef.current) {
        const rect = renderer.domElement.getBoundingClientRect();
        const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
        if (relY > 0.18 && relY < 0.5) {
          const now = performance.now();
          if (now - lastRubTimeRef.current > 650) {
            rubScoreRef.current = 0;
            lastRubDirRef.current = 0;
          }
          if (lastRubXRef.current !== null) {
            const dx = e.clientX - lastRubXRef.current;
            if (Math.abs(dx) > 4) {
              const dir = dx > 0 ? 1 : -1;
              if (lastRubDirRef.current !== 0 && dir !== lastRubDirRef.current) {
                rubScoreRef.current += 1;
              }
              lastRubDirRef.current = dir;
              lastRubTimeRef.current = now;
              if (rubScoreRef.current >= 3) {
                rubScoreRef.current = 0;
                enterState('wave', 2400, {
                  bubbleText: pick(EXCLAMATIONS.pet),
                  particle: { symbol: '♥', color: '#f472b6', count: 4 },
                  sfx: 'giggle',
                });
              }
            }
          }
          lastRubXRef.current = e.clientX;
        }
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (previewAnim || e.button !== 0) return;
      if (!checkHitMelody(e.clientX, e.clientY)) return;
      pendingHover = null;
      isPointerDownRef.current = true;
      isDraggingRef.current = false;
      dragStartScreenRef.current = { x: e.screenX, y: e.screenY };
      dragStartWinRef.current = { x: posRef.current.x, y: posRef.current.y };
      lastDragXRef.current = e.screenX;
      lastUserActivityRef.current = performance.now();
      renderer.domElement.setPointerCapture(e.pointerId);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!isPointerDownRef.current) return;
      isPointerDownRef.current = false;
      try {
        renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }

      if (isDraggingRef.current) {
        if (e.type === 'pointerup') onPointerMove(e);
        isDraggingRef.current = false;
        dragTiltRef.current = 0;
        const floorY = getFloorY(workAreaRef.current, winSizeRef.current.height);
        if (posRef.current.y < floorY - 4) {
          // Released in the air — fall smoothly back down to the bottom floor!
          isFallingRef.current = true;
          fallVelocityYRef.current = 0;
        } else {
          posRef.current.y = floorY;
          positionDirty = true;
          enterState('idle', 5000, {
            bubbleText: pick(EXCLAMATIONS.drop),
            particle: { symbol: '✦', color: '#fbbf24', count: 2 },
            sfx: 'drop',
          });
        }
        flushPosition();
        scheduleNextDecision(configRef.current.energy);
      } else if (e.type === 'pointerup') {
        const roll = Math.random();
        if (roll < 0.5) {
          enterState('wave', 2400, {
            bubbleText: pick(EXCLAMATIONS.poke),
            particle: { symbol: '♥', color: '#f472b6', count: 3 },
            sfx: 'happy',
          });
        } else {
          enterState('dance', 3400, {
            bubbleText: pick(EXCLAMATIONS.poke),
            particle: { symbol: '♪', color: '#38bdf8', count: 3 },
            sfx: 'giggle',
          });
        }
      }
    };

    const onDoubleClick = (e: MouseEvent) => {
      if (previewAnim || !checkHitMelody(e.clientX, e.clientY)) return;
      companionSounds.play('cheer');
      showBubble('Planner! ♪', 1600);
      window.melodyDesktop?.openPlanner();
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      if (previewAnim || !checkHitMelody(e.clientX, e.clientY)) return;
      window.melodyDesktop?.showContextMenu();
    };

    const onPointerLeave = () => {
      pendingHover = null;
      if (!isDraggingRef.current && !previewAnim) {
        setClickThrough(true);
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('pointerleave', onPointerLeave);

    let blinkTimer = 0;
    let nextBlinkIn = 2.5;
    let smoothLookX = 0;
    let smoothLookY = 0;
    let lastStepSoundAt = 0;
    let animFrame: number | null = null;
    let lastFrameAt: number | null = null;

    const pickAutonomousAction = (now: number) => {
      if (isFallingRef.current) return;
      const energy = configRef.current.energy;
      const idleSec = (now - lastUserActivityRef.current) / 1000;
      const wa = workAreaRef.current;
      const ws = winSizeRef.current;

      if (idleSec > 60 || (energy === 'sleepy' && idleSec > 25)) {
        enterState('sit', 24000, { bubbleText: pick(EXCLAMATIONS.sit) });
        scheduleNextDecision(energy);
        return;
      }

      const roll = Math.random();
      if (energy === 'sleepy') {
        if (roll < 0.6) {
          enterState('sit', 20000, { bubbleText: 'Mmm~' });
        } else {
          const destX = wa.x + 32 + Math.random() * Math.max(80, wa.width - ws.width - 64);
          startWalkTo(destX, false, () => enterState('sit', 14000));
        }
        scheduleNextDecision(energy);
        return;
      }

      const chaseChance = energy === 'lively' ? 0.18 : 0.07;

      if (roll < 0.44) {
        // Stroll horizontally along the bottom edge
        const destX = wa.x + 32 + Math.random() * Math.max(80, wa.width - ws.width - 64);
        startWalkTo(destX, false, () => enterState('idle', 4500));
      } else if (roll < 0.44 + chaseChance) {
        // Trot horizontally along the bottom edge to stand beneath the cursor
        const c = cursorScreenRef.current;
        startWalkTo(c.x - ws.width * 0.5, true, () => {
          enterState('wave', 2600, {
            bubbleText: 'Ooh! ♪',
            particle: { symbol: '♥', color: '#f472b6', count: 2 },
            sfx: 'happy',
          });
        });
      } else if (roll < 0.8) {
        enterState('dance', 4500, {
          bubbleText: pick(EXCLAMATIONS.dance),
          particle: { symbol: '♪', color: '#f472b6', count: 4 },
          sfx: 'happy',
        });
      } else if (roll < 0.9) {
        enterState('wave', 2800, {
          bubbleText: pick(EXCLAMATIONS.wave),
          particle: { symbol: '✦', color: '#38bdf8', count: 2 },
          sfx: 'pop',
        });
      } else {
        enterState('sit', 15000, { bubbleText: pick(EXCLAMATIONS.sit) });
      }
      scheduleNextDecision(energy);
    };

    const animate = (now: number) => {
      animFrame = requestAnimationFrame(animate);
      const frameSeconds = lastFrameAt === null ? 0 : (now - lastFrameAt) / 1000;
      const delta = Math.min(0.05, frameSeconds);
      const motionDelta = Math.min(0.1, frameSeconds);
      lastFrameAt = now;

      // Restore the clip pose before the mixer samples the next frame.
      if (!previewAnim) {
        head?.quaternion.copy(headPose);
        neck?.quaternion.copy(neckPose);
      }
      if (mixer) {
        mixer.update(motionDelta);
        for (const [action, endTime] of fadingActions) {
          if (mixer.time >= endTime) {
            action.stop();
            fadingActions.delete(action);
          }
        }
      }

      if (!previewAnim) {
        const st = stateRef.current;
        const floorY = getFloorY(workAreaRef.current, winSizeRef.current.height);

        // Gravity fall back to the bottom edge if dragged up and released
        if (!isDraggingRef.current && (isFallingRef.current || posRef.current.y < floorY - 2)) {
          isFallingRef.current = true;
          moveTargetRef.current = null;
          const initialVelocity = fallVelocityYRef.current;
          fallVelocityYRef.current = Math.min(1800, initialVelocity + 2600 * motionDelta);
          posRef.current.y += (initialVelocity + fallVelocityYRef.current) * 0.5 * motionDelta;
          positionDirty = true;

          if (posRef.current.y >= floorY) {
            posRef.current.y = floorY;
            fallVelocityYRef.current = 0;
            isFallingRef.current = false;
            enterState('idle', 4500, {
              bubbleText: pick(EXCLAMATIONS.drop),
              particle: { symbol: '✦', color: '#fbbf24', count: 3 },
              sfx: 'drop',
            });
          }
        } else if (!isDraggingRef.current) {
          const target = moveTargetRef.current;

          if (target && st === 'walk') {
            const dx = target.x - posRef.current.x;
            const dist = Math.abs(dx);
            const speedPxPerSec = target.fast
              ? 195
              : configRef.current.energy === 'sleepy'
                ? 85
                : 130;

            const step = speedPxPerSec * motionDelta;
            positionDirty = true;
            if (dist <= step) {
              posRef.current.x = target.x;
              posRef.current.y = floorY;
              const onArrive = target.onArrive;
              moveTargetRef.current = null;
              targetYawRef.current = 0;
              if (onArrive) {
                onArrive();
              } else {
                enterState('idle', 4500);
              }
            } else {
              posRef.current.x += Math.sign(dx) * step;
              posRef.current.y = floorY;

              targetYawRef.current = dx > 0 ? 0.62 : -0.62;

              if (now - lastStepSoundAt > 360) {
                lastStepSoundAt = now;
                companionSounds.play('step');
              }
            }
          } else {
            targetYawRef.current = 0;
          }

          if (stateRef.current !== 'walk' && now - stateStartRef.current >= stateDurationRef.current) {
            enterState('idle', 6000);
          }

          if (stateRef.current === 'idle' && now >= nextAutoDecisionRef.current) {
            pickAutonomousAction(now);
          }
        }

        // Smooth body yaw & drag tilt
        facingYawRef.current +=
          (targetYawRef.current - facingYawRef.current) * Math.min(1, delta * 8);
        dragTiltRef.current *= Math.max(0, 1 - delta * 8);
        flushPosition();
        if (pendingHover) {
          const event = pendingHover;
          pendingHover = null;
          updateHover(event);
        }
      }

      if (currentVrm) {
        if (!previewAnim) {
          currentVrm.scene.rotation.y = facingYawRef.current;
          currentVrm.scene.rotation.z = isDraggingRef.current ? -dragTiltRef.current : 0;

          // Global cursor eye + subtle head tracking on top of .vrma
          const eyeScreenX = posRef.current.x + winSizeRef.current.width * 0.5;
          const eyeScreenY = posRef.current.y + winSizeRef.current.height * 0.34;
          const rawLookX = THREE.MathUtils.clamp((cursorScreenRef.current.x - eyeScreenX) / 420, -1, 1);
          const rawLookY = THREE.MathUtils.clamp((eyeScreenY - cursorScreenRef.current.y) / 360, -1, 1);
          const lookWeight = stateRef.current === 'dance' ? 0.3 : 1;

          const lerpAlpha = Math.min(1, delta * 7.5);
          smoothLookX += (rawLookX * lookWeight - smoothLookX) * lerpAlpha;
          smoothLookY += (rawLookY * lookWeight - smoothLookY) * lerpAlpha;

          lookAtTarget.position.set(smoothLookX * 1.6, 1.42 + smoothLookY * 0.9, 2.2);

          if (neck) {
            neckPose.copy(neck.quaternion);
            neck.rotation.y += smoothLookX * 0.1;
            neck.rotation.x -= smoothLookY * 0.06;
          }
          if (head) {
            headPose.copy(head.quaternion);
            head.rotation.y = THREE.MathUtils.clamp(head.rotation.y + smoothLookX * 0.18, -0.5, 0.5);
            head.rotation.x = THREE.MathUtils.clamp(head.rotation.x - smoothLookY * 0.12, -0.35, 0.35);
          }
        }

        // Natural blinking & state-appropriate facial expressions
        blinkTimer += delta;
        let blinkVal = 0;
        if (!previewAnim && blinkTimer >= nextBlinkIn) {
          const blinkPhase = (blinkTimer - nextBlinkIn) / 0.15;
          if (blinkPhase < 1) {
            blinkVal = Math.sin(blinkPhase * Math.PI);
          } else {
            blinkTimer = 0;
            nextBlinkIn = 2.2 + Math.random() * 3.4;
          }
        }
        const st = stateRef.current;
        currentVrm.expressionManager?.setValue('blink', blinkVal);
        currentVrm.expressionManager?.setValue(
          'happy',
          st === 'dance' ? 0.8 : st === 'wave' ? 0.65 : st === 'sit' ? 0.3 : 0.18
        );
        currentVrm.expressionManager?.setValue('relaxed', st === 'sit' ? 0.35 : 0);

        currentVrm.update(delta);
      }

      renderer.render(scene, camera);
    };

    function stopRendering() {
      if (animFrame !== null) cancelAnimationFrame(animFrame);
      animFrame = null;
      lastFrameAt = null;
      pendingHover = null;
    }

    function startRendering() {
      if (ready && !stillPreview && !document.hidden && animFrame === null) {
        animFrame = requestAnimationFrame(animate);
      }
    }

    const onVisibilityChange = () => {
      if (document.hidden) stopRendering();
      else startRendering();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width: w, height: h } = entry.contentRect;
        if (w > 0 && h > 0) {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
          if (ready && stillPreview) renderer.render(scene, camera);
        }
      }
    });
    resizeObserver.observe(container);

    return () => {
      disposed = true;
      stopRendering();
      playAnimRef.current = null;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resizeObserver.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('pointerleave', onPointerLeave);
      mixer?.stopAllAction();
      VRMUtils.deepDispose(scene);
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [enterState, scheduleNextDecision, showBubble, spawnParticles, startWalkTo]);

  return (
    <div
      ref={containerRef}
      className="relative h-screen w-screen select-none overflow-hidden bg-transparent"
    >
      {bubble && (
        <div
          key={bubble.id}
          className="companion-bubble pointer-events-none absolute top-2 left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/80 bg-white/92 px-3 py-1 text-xs font-black text-slate-800 shadow-[0_6px_18px_rgba(15,23,42,0.16)] backdrop-blur-md"
        >
          {bubble.text}
        </div>
      )}

      {particles.map((p) => (
        <span
          key={p.id}
          className="companion-particle pointer-events-none absolute z-10 text-base font-black drop-shadow-[0_2px_4px_rgba(0,0,0,0.18)]"
          style={{
            left: `${p.leftPct}%`,
            top: `${p.topPct}%`,
            color: p.color,
          }}
        >
          {p.symbol}
        </span>
      ))}

      {loading && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
        </div>
      )}
    </div>
  );
}
