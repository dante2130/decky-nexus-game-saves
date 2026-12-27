import { callable } from "@decky/api";
import { afterPatch, createReactTreePatcher, findInReactTree, findModule, injectFCTrampoline, type Patch } from "@decky/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useLanguage } from "./i18n";

export type MenuTarget = {id:string; name:string};
const lookup = callable<[string,string,string], {target?:MenuTarget}>("request");
let enabled = false;
const listeners = new Set<() => void>();
export function enableOverlay(value: boolean) {
  enabled = value;
  listeners.forEach(update => update());
}
function subscribe(update: () => void) {
  listeners.add(update);
  return () => { listeners.delete(update); };
}

function GameMenuButton({appId, Row, onOpen}: {
  appId:number; Row:React.ComponentType<any>; onOpen:(target:MenuTarget)=>void;
}) {
  const active = useSyncExternalStore(subscribe, () => enabled);
  const {t} = useLanguage();
  const [match, setMatch] = useState<{appId:number; target?:MenuTarget}>();
  useEffect(() => {
    if (!active || !appId) return;
    let live = true;
    async function update() {
      try {
        const {target} = await lookup("overlay", String(appId >>> 0), "");
        if (live) setMatch({appId, target});
      } catch {
        if (live) setMatch(undefined);
      }
    }
    void update();
    const timer = setInterval(update, 6000);
    return () => { live = false; clearInterval(timer); };
  }, [active, appId]);
  const target = active && match?.appId === appId && match.target;
  return target ? <Row text={t.menuName} disabled={false} active={false} onActivate={() => onOpen(target)} /> : null;
}

function isStandalone(component: unknown) {
  return typeof component === "function" && component.toString().includes("StandaloneAppRunningControls");
}

// The bundled Steam client keeps the running controls private. Follow the app
// sibling of the main navigation list, skipping the remote stream controls.
export function createRunningMenuPatch(onOpen: (target: MenuTarget) => void) {
  const controls = (tree: any) => {
    const siblings = tree?.props?.children?.props?.children;
    return Array.isArray(siblings) && siblings.find(node =>
      node?.props?.app?.appid && typeof node.type === "function" && "visible" in node.props);
  };
  const patch = runningControlsPatch(onOpen, [controls]);
  return (tree: any) => {
    if (controls(tree)) patch([], tree);
  };
}

function runningControlsPatch(onOpen: (target: MenuTarget) => void, steps: Array<(tree: any) => any>) {
  return createReactTreePatcher([
    ...steps,
    (tree: any) => findInReactTree(tree, node => node?.props?.app && typeof node?.type === "function"),
    (tree: any) => findInReactTree(tree, node => node?.props?.app && node?.props?.navRef),
  ], (args: any[], tree: any) => {
    const appId = args[0]?.app?.appid;
    const box = findInReactTree(tree, node => Array.isArray(node?.props?.children?.[0])
      && node.props.children[0].some((entry: any) => entry?.props?.text && entry.props.onActivate));
    if (!appId || !box) return tree;
    const [rows, ...rest] = box.props.children;
    if (rows.some((entry: any) => entry?.key === "nexus-game-saves-overlay")) return tree;
    const template = rows.find((entry: any) => entry?.props?.text && entry.props.onActivate);
    const achievements = rows.findIndex((entry: any) => entry?.key === "nexus-game-achievements");
    const details = rows.findIndex((entry: any) => entry?.key === "details");
    const exit = rows.findIndex((entry: any) => entry?.key === "exit");
    const items = [...rows];
    items.splice(achievements >= 0 ? achievements + 1 : details >= 0 ? details + 1 : exit >= 0 ? exit : items.length, 0,
      <GameMenuButton key="nexus-game-saves-overlay" Row={template.type} appId={appId} onOpen={onOpen} />);
    box.props.children = [items, ...rest];
    return tree;
  }, "NexusRunningSavesButton");
}

export function installStandalone(onOpen:(target:MenuTarget)=>void) {
  const patches: Patch[] = [];
  const module = findModule((value: any) => value && typeof value === "object" && Object.values(value).some(isStandalone));
  if (module) {
    for (const component of Object.values(module) as any[]) {
      if (!isStandalone(component)) continue;
      const trampoline = injectFCTrampoline(component);
      patches.push(afterPatch(trampoline, "component", runningControlsPatch(onOpen, [])));
    }
  }
  return () => patches.reverse().forEach(patch => patch.unpatch());
}
