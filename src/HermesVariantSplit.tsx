import {useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import {ChevronDown} from 'lucide-react';
import {useHermesVariants} from './hermesVariantsClient';
import type {HermesVariantView} from './hermesVariants';
import {
  HERMES_EXTERNAL_VARIANT_EVENT, hermesExternalPressPlan, hermesExternalVariantItems, hermesExternalVariantMenuNote, hermesExternalVariantKey, hermesExternalVariantTag,
  readHermesExternalVariant, writeHermesExternalVariant,
  type HermesExternalSurface, type HermesExternalVariant, type HermesExternalVariantItem,
} from './hermesExternalVariants';

/** The provider names the shared Workroom view knows this Mac's Hermes has, or null when it could not be asked. */
export function hermesViewProviders(view: Pick<HermesVariantView, 'items' | 'checked'>): ReadonlySet<string> | null {
  return view.checked ? new Set(view.items.filter(item => item.available).map(item => item.provider)) : null;
}

/** The remembered pick for one surface, followed live across this window and the others (like 「워크룸 새 세션 AI」). */
export function useHermesExternalVariant(surface: HermesExternalSurface): [HermesExternalVariant, (variant: HermesExternalVariant) => void] {
  const [variant, setVariant] = useState<HermesExternalVariant>(() => readHermesExternalVariant(surface));
  useEffect(() => {
    const read = () => setVariant(readHermesExternalVariant(surface));
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === hermesExternalVariantKey(surface)) read(); };
    read();
    window.addEventListener(HERMES_EXTERNAL_VARIANT_EVENT, read);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(HERMES_EXTERNAL_VARIANT_EVENT, read); window.removeEventListener('storage', onStorage); };
  }, [surface]);
  return [variant, next => { writeHermesExternalVariant(surface, next); setVariant(next); }];
}

const SURFACE_NAME: Readonly<Record<HermesExternalSurface, string>> = {terminal: '외부 터미널', app: 'Hermes 앱'};

/**
 * The Hermes button of 「외부 터미널」 or 「외부 공급자 앱」 with a small caret beside it: the caret opens the Workroom's own
 * Hermes items (Hermes · 기본 / Hermes · Claude / Hermes · Codex) plus Hermes · Antigravity, each off with its reason where
 * that surface cannot run it (src/hermesExternalVariants.ts). Picking an item opens Hermes that way right away and
 * remembers it for that surface; the button then launches the remembered item, and names it when it is not 「기본」.
 *
 * 2026-12-21 (사용자 보고 「Hermes 변형 선택이 작동이 잘 안 한다」): picking used to only remember, so choosing
 * 「Hermes · Claude」 opened nothing until the Hermes button was pressed again — it read as a menu that did nothing.
 */
export function HermesVariantSplit({surface, testId, worktreePath, title, style, children, onLaunch, onRefused, windows = false, initialOpen = false, items: itemsOverride, remembered: rememberedOverride}: {
  surface: HermesExternalSurface;
  testId: string;
  worktreePath?: string;
  title?: string;
  style: CSSProperties;
  children: ReactNode;
  onLaunch(variant: HermesExternalVariant): unknown;
  /** The person-readable reason a remembered item cannot run now (a lost credential); nothing is launched instead. */
  onRefused(reason: string): void;
  windows?: boolean;
  /** Fixtures: render the menu open, with given items and a given remembered pick. */
  initialOpen?: boolean;
  items?: readonly HermesExternalVariantItem[];
  remembered?: HermesExternalVariant;
}) {
  const view = useHermesVariants();
  const providers = hermesViewProviders(view), providerKey = providers ? [...providers].sort().join(',') : null;
  const items = useMemo(() => itemsOverride ?? hermesExternalVariantItems(surface, providerKey === null ? null : new Set(providerKey.split(',').filter(Boolean)), {windows}),
    [itemsOverride, surface, windows, providerKey]);
  const [stored, remember] = useHermesExternalVariant(surface);
  const remembered = rememberedOverride ?? stored;
  const [open, setOpen] = useState(initialOpen);
  const wrap = useRef<HTMLSpanElement | null>(null), caret = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not([disabled])')?.focus({preventScroll: true});
    const outside = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); caret.current?.focus(); } };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  const current = items.find(item => item.variant === remembered) ?? items[0]!;
  const tag = hermesExternalVariantTag(remembered);
  const launch = (variant: HermesExternalVariant) => {
    const plan = hermesExternalPressPlan(variant, items);
    if ('refused' in plan) onRefused(plan.refused); else onLaunch(plan.launch);
  };
  const press = () => launch(remembered);
  /** A pick is a launch of that item (a split button's menu runs what it names) and becomes the button's next launch. */
  const pick = (item: HermesExternalVariantItem) => {
    if (!item.supported) return;
    remember(item.variant); setOpen(false); caret.current?.focus();
    launch(item.variant);
  };
  return <span ref={wrap} data-hermes-variant-split={testId} style={{position: 'relative', display: 'inline-flex', alignItems: 'stretch', gap: 0}}>
    <button type="button" data-testid={testId} data-worktree-path={worktreePath} data-hermes-variant={remembered} style={{...style, borderTopRightRadius: 0, borderBottomRightRadius: 0}}
      title={tag ? `${title ?? ''}${title ? ' · ' : ''}${current.label}${current.model ? ` (${current.model} · ${current.provider})` : ''}` : title}
      onClick={event => { event.stopPropagation(); press(); }}>{children}{tag ? ` · ${tag}` : ''}</button>
    <button type="button" ref={caret} data-testid={`${testId}-variant`} aria-haspopup="menu" aria-expanded={open}
      aria-label={`${SURFACE_NAME[surface]} Hermes 실행 종류 고르기 (지금: ${current.label})`} title={`Hermes 실행 종류 · 지금: ${current.label}`}
      style={{...style, borderLeft: 'none', borderTopLeftRadius: 0, borderBottomLeftRadius: 0, paddingLeft: 3, paddingRight: 3}}
      onClick={event => { event.stopPropagation(); setOpen(value => !value); }}><ChevronDown style={{width: 8, height: 8}}/></button>
    {open && <div role="menu" aria-label={`${SURFACE_NAME[surface]} Hermes 실행 종류`} data-testid={`${testId}-variant-menu`}
      onClick={event => event.stopPropagation()}
      style={{position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 60, minWidth: 240, maxWidth: 320, padding: 4, borderRadius: 8,
        border: '1px solid var(--border-mild)', background: 'var(--bg-card)', boxShadow: '0 8px 24px rgb(0 0 0 / 0.25)', display: 'flex', flexDirection: 'column', gap: 2}}>
      {items.map(item => <button key={item.variant} type="button" role="menuitemradio" aria-checked={item.variant === remembered} disabled={!item.supported}
        data-variant={item.variant} data-testid={`${testId}-variant-${item.variant}`} title={item.supported ? undefined : item.reason}
        onClick={() => pick(item)}
        style={{font: 'inherit', textAlign: 'left', padding: '6px 8px', borderRadius: 6, border: 'none', cursor: item.supported ? 'pointer' : 'not-allowed',
          background: item.variant === remembered ? 'rgb(var(--accent-rgb) / 0.12)' : 'transparent', color: 'var(--text-primary)', opacity: item.supported ? 1 : 0.6}}>
        <span style={{display: 'block', fontSize: 11, fontWeight: 600}}>{item.variant === remembered ? '✓ ' : ''}{item.label}</span>
        <span style={{display: 'block', fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.45, wordBreak: 'keep-all', overflowWrap: 'break-word'}}>
          {item.supported ? (item.model ? `${item.model} · ${item.provider}` : '현재 Hermes 설정 그대로') : hermesExternalVariantMenuNote(item)}</span>
      </button>)}
      <span style={{fontSize: 10, color: 'var(--text-secondary)', padding: '4px 8px 2px', lineHeight: 1.45}}>고르면 바로 그 종류로 열고, 이 줄의 Hermes 버튼도 다음부터 그 종류로 엽니다.</span>
    </div>}
  </span>;
}
