import { createRunningMenuPatch, enableOverlay, installStandalone, type MenuTarget } from "./game-menu";
import { getPosition, setPosition, installSteamMainMenuEntry } from "./steam-main-menu";
import { callable, definePlugin, routerHook } from "@decky/api";
import { Focusable, TextField, Navigation, ModalRoot, type ShowModalResult, DropdownItem, ToggleField, SliderField, PanelSection, PanelSectionRow, DialogButton, ConfirmModal, showModal } from "@decky/ui";
import { applyLanguage, errorText, useLanguage, type Preference } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { FaArrowLeft, FaChevronDown, FaCheck, FaExclamationTriangle, FaHandPaper, FaHistory, FaSignOutAlt, FaTrashAlt, FaHourglassHalf, FaSave, FaSyncAlt } from "react-icons/fa";

type Game = {backupCount: number; lastBackupMs: number | null; id: string; name: string; cover?: string; installed: boolean; archived?: boolean; active: boolean};
import { defaultView, kinds, kind, toggleKind, visibleVersions, type Version } from "./versions";
const statusIcons = {manual:FaHandPaper, exit:FaSignOutAlt, beforeRestore:FaHistory, damaged:FaExclamationTriangle};
type Result = {steamMenu?:boolean; gameMenu?:boolean; language?: Preference; autoBackup?: boolean; archived?: boolean; limit?: number; games?: Game[]; versions?: Version[]; blocked?: boolean; error?: string};
const request = callable<[string,string,string], Result>("request");
class PanelEvents extends EventTarget {
  navigation = {detail:false, busy:false};
  dismissFilter?: () => void;
  private consumedUntil = 0;

  consumeBack() {
    if (this.dismissFilter) {
      this.dismissFilter();
      return true;
    }
    // A single B press can reach both the focused control and the outer modal.
    return performance.now() < this.consumedUntil;
  }

  filterClosed() {
    this.consumedUntil = performance.now() + 250;
  }
}
const quickAccess = new PanelEvents();
let steamMenuVisible = false;
function applyMenus(data: Result) {
  if (typeof data.steamMenu === "boolean") steamMenuVisible = data.steamMenu;
  if (typeof data.gameMenu === "boolean") enableOverlay(data.gameMenu);
}

const iconStyle = {width:32, minWidth:32, height:32, padding:0, display:"grid", placeItems:"center"};


function PluginTitle({refreshEvents = quickAccess, popup = false}: {refreshEvents?: PanelEvents; popup?:boolean}) {
  const {t} = useLanguage();
  const [state, setState] = useState(refreshEvents.navigation);
  useEffect(() => {
    const update = () => setState(refreshEvents.navigation);
    refreshEvents.addEventListener("navigation", update);
    update();
    return () => refreshEvents.removeEventListener("navigation", update);
  }, []);
  return <div style={{width:"100%", display:"flex", alignItems:"center", gap:6}}>
    {state.detail && <DialogButton aria-label={t.back} disabled={state.busy} style={iconStyle}
      onClick={() => refreshEvents.dispatchEvent(new Event("back"))}>
      <FaArrowLeft size={16}/>
    </DialogButton>}
    {popup
      ? <h1 style={{flex:1, margin:0}}>{t.menuName}</h1>
      : <span style={{flex:1, fontSize:16}}>{t.menuName}</span>}
    <DialogButton aria-label={t.refresh} disabled={state.busy} style={iconStyle}
      onClick={() => refreshEvents.dispatchEvent(new Event("refresh"))}>
      <FaSyncAlt size={16} />
    </DialogButton>
  </div>;
}

type Choice = {id:string; label:string; checked:boolean; choose:()=>void};

function VersionPicker({events, title, label, options, multiple = false}: {
  events:PanelEvents; title:string; label:string; options:Choice[]; multiple?:boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLDivElement>(null);

  function dismiss() {
    delete events.dismissFilter;
    events.filterClosed();
    setExpanded(false);
    trigger.current?.focus();
  }

  function toggle() {
    if (expanded) return dismiss();
    events.dismissFilter?.();
    events.dismissFilter = dismiss;
    setExpanded(true);
  }

  useEffect(() => {
    if (!expanded) return;
    const close = events.dismissFilter;
    first.current?.focus();
    return () => {
      if (events.dismissFilter === close) delete events.dismissFilter;
    };
  }, [expanded, events]);

  function cancel(event: {stopPropagation():void; preventDefault():void}) {
    if (!events.consumeBack()) return;
    event.stopPropagation();
    event.preventDefault();
  }

  return <Focusable flow-children="column" style={{width:"100%"}}
    onCancelButton={expanded ? cancel : undefined} onCancel={expanded ? cancel : undefined}
    onKeyDownCapture={event => { if (event.key === "Escape") cancel(event); }}>
    <DialogButton ref={trigger} aria-label={title + ": " + label} aria-expanded={expanded}
      onClick={toggle} onCancelButton={expanded ? cancel : undefined}
      style={{width:"100%", minWidth:0, padding:"9px 10px", whiteSpace:"normal", lineHeight:1.4}}>
      <span style={{display:"flex", alignItems:"center", justifyContent:"space-between", gap:8, textAlign:"left"}}>
        {label}<FaChevronDown size={12} style={{flexShrink:0,transform:expanded ? "rotate(180deg)" : undefined}}/>
      </span>
    </DialogButton>
    {expanded && <div style={{display:"grid", gap:4, padding:"6px 0"}}>
      {options.map((option,index) => (
        <DialogButton key={option.id} ref={index === 0 ? first : undefined}
          aria-pressed={option.checked} onCancelButton={cancel}
          style={{width:"100%", minWidth:0, textAlign:"left", padding:"6px 10px", whiteSpace:"normal", lineHeight:1.4}}
          onClick={() => {
            option.choose();
            if (!multiple) dismiss();
          }}>
          <span style={{display:"inline-block",width:20}}>{option.checked ? "✓" : ""}</span>
          {option.label}
        </DialogButton>
      ))}
    </div>}
  </Focusable>;
}

function Content({initial, refreshEvents = quickAccess, surface}: {
  initial?: MenuTarget; refreshEvents?: PanelEvents; surface: "decky" | "menu" | "overlay";
}) {
  const [quick, setQuick] = useState<{id:string; pending?:boolean; error?:string}>();
  useEffect(() => {
    if (!quick || quick.pending) return;
    const timer = setTimeout(() => setQuick(undefined), quick.error ? 7000 : 3000);
    return () => clearTimeout(timer);
  }, [quick]);
  const [view, setView] = useState(defaultView);
  const [gameQuery, setGameQuery] = useState("");
  const [position, changePosition] = useState(getPosition);
  const {t, locale, preference} = useLanguage();
  const date = (v: Version) => new Date(Number(v.id.slice(0,13))).toLocaleString(locale);
  const backupDate = new Intl.DateTimeFormat(locale, {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"
  });
  const plural = new Intl.PluralRules(locale);
  function backupSummary(game: Game) {
    if (!game.lastBackupMs) return t.empty;
    const form = plural.select(game.backupCount);
    const word = form === "one" ? t.one : form === "few" ? t.few : t.many;
    return `${game.backupCount} ${word} · ${backupDate.format(game.lastBackupMs)}`;
  }
  const [result, setResult] = useState<Result>({});
  const [game, select] = useState<MenuTarget & {archived?:boolean} | undefined>(initial);
  const [limit, setLimit] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [refresh, reload] = useState(0);

  useEffect(() => {
    refreshEvents.navigation = {detail:!!game, busy};
    refreshEvents.dispatchEvent(new Event("navigation"));
  }, [game, busy]);

  useEffect(() => {
    const back = () => {
      if (!refreshEvents.consumeBack()) open();
    };
    refreshEvents.addEventListener("back", back);
    const refreshList = () => { setMessage(""); reload(n => n + 1); };
    refreshEvents.addEventListener("refresh", refreshList);
    return () => {
      refreshEvents.removeEventListener("back", back);
      refreshEvents.removeEventListener("refresh", refreshList);
      refreshEvents.navigation = {detail:false, busy:false};
      refreshEvents.dispatchEvent(new Event("navigation"));
    };
  }, []);

  useEffect(() => {
    if (busy) return;
    let closed = false;
    async function load() {
      try {
        const data = await request(game ? "versions" : "list", game?.id || "", "");
        if (!closed) {
          applyMenus(data);
          changePosition(getPosition());
          if (data.language) applyLanguage(data.language);
          setResult(data);
        }
      } catch (error) {
        if (!closed) setResult({error:String(error)});
      }
    }
    void load();
    const timer = setInterval(load, 8000);
    return () => { closed = true; clearInterval(timer); };
  }, [game, busy, refresh]);

  function open(next?: Game) {
    setView(defaultView);
    setResult({});
    setMessage("");
    select(next);
  }

  async function toggleMenu(action: "steam_menu" | "game_menu", value: boolean) {
    if (busy) return;
    setMessage("");
    setBusy(true);
    try {
      const saved = await request(action, "", String(value));
      if (saved.error) throw Error(saved.error);
      applyMenus(saved);
      setResult(old => ({...old, ...saved}));
    } catch {
      setMessage("errMenu");
    } finally {
      setBusy(false);
    }
  }

  async function changeLanguage(value: Preference) {
    if (busy || value === preference) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await request("language", "", value);
      if (data.language) applyLanguage(data.language);
      else setMessage("errLanguage");
    } catch {
      setMessage("errLanguage");
    } finally {
      setBusy(false);
    }
  }

  async function setAutoBackup(enabled: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await request("auto_backup", "", String(enabled));
      if (data.error) setMessage(data.error);
      else setResult(data);
    } catch {
      setMessage(t.saveFailed);
    } finally {
      setBusy(false);
    }
  }

  async function run(action: "backup" | "restore" | "delete" | "delete_all" | "limit", version?: Version) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await request(action, game?.id || "", action === "limit" ? String(limit) : action === "delete_all" ? result.versions!.map(v=>v.id).join(",") : version?.id || "");
      if (action === "limit") {
        if (!data.error) {
          setResult(old => ({...old, limit:data.limit}));
          setLimit(undefined);
        }
        setMessage(data.error || t.limitSaved);
        return;
      }
      if (!data.error) setResult(data);
      setMessage(data.error || (action === "delete_all" ? t.allDeleted : action === "delete" ? t.deleted : version ? t.restored : t.created));
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function quickBackup(item: Game) {
    if (busy || !item.installed || item.active) return;
    setBusy(true);
    setMessage("");
    setQuick({id:item.id, pending:true});
    try {
      const data = await request("backup", item.id, "");
      const versions = data.versions;
      if (data.error || !versions?.length) {
        setQuick({id:item.id, error:data.error || "errEmpty"});
        return;
      }
      setResult(old => ({...old, games:old.games?.map(row => row.id !== item.id ? row : {
        ...row, backupCount:versions.length, lastBackupMs:Number(versions[0].id.slice(0,13))
      })}));
      setQuick({id:item.id});
    } catch (error) {
      setQuick({id:item.id, error:String(error)});
    } finally {
      setBusy(false);
    }
  }

  function row(item: Game) {
    const feedback = quick?.id === item.id ? quick : undefined;
    return <PanelSectionRow key={item.id}>
      <div style={{marginBottom:8}}>
        <Focusable flow-children="horizontal" style={{display:"flex", gap:6, width:"100%", alignItems:"stretch"}}>
          <DialogButton disabled={busy || (!item.installed && !item.archived)}
            style={{flex:1, minWidth:0, padding:"6px 8px"}} onClick={() => open(item)}>
            <div style={{display:"flex", alignItems:"center", gap:8, textAlign:"left", whiteSpace:"normal", lineHeight:1.25}}>
              {item.cover ? <img src={item.cover} width={48} height={48} alt="" style={{flex:"0 0 48px",objectFit:"cover",objectPosition:"center",borderRadius:4}}/> : <FaSave/>}
              <div style={{minWidth:0, overflowWrap:"anywhere"}}>
                <div>{item.name}</div>
                <div style={{marginTop:4, fontSize:12, fontWeight:400, opacity:0.8}}>
                  {backupSummary(item)}
                </div>
              </div>
            </div>
          </DialogButton>
          {item.installed && <DialogButton disabled={busy || item.active}
            aria-label={t.create + " — " + item.name} onOKActionDescription={t.create}
            style={{flex:"0 0 44px", width:44, minWidth:44, padding:0, display:"grid", placeItems:"center"}}
            onClick={() => quickBackup(item)}>
            {feedback?.pending ? <FaHourglassHalf size={16}/> : feedback && !feedback.error ? <FaCheck size={18}/> : <FaSave size={18}/>}
          </DialogButton>}
        </Focusable>
        {feedback && <div role={feedback.error ? "alert" : "status"} style={{fontSize:13, padding:"5px 4px 0", overflowWrap:"anywhere"}}>
          {feedback.pending ? t.working : feedback.error ? errorText(t, feedback.error) : t.created}
        </div>}
      </div>
    </PanelSectionRow>;
  }
  const query = gameQuery.trim().toLocaleLowerCase();
  const games = (result.games || []).filter(g => !query || g.name.toLocaleLowerCase().includes(query));
  const installed = games.filter(g => g.installed && !g.active);
  const active = games.filter(g => g.active);
  const visible = visibleVersions(result.versions ?? [], view, t, locale);
  const selected = view.selected;
  const filterLabel = !selected.length ? t.allStatuses : selected.length === 1
    ? t[selected[0]] : t.selected + ": " + selected.length;
  const sortLabels = {date:t.sortDate, size:t.sortSize, kind:t.sortType};
  const archived = game?.archived || result.archived;
  const archives = games.filter(g => g.archived);
  const history = games.filter(g => !g.installed && !g.archived && !g.active);
  const disabled = archived || busy || result.blocked || !result.versions;
  const status = errorText(t, result.error || message) || (!result.games && !result.versions && t.loading);
  return <>
    {(game && busy || status) && !result.games && <PanelSection>
      {busy && game ? t.working : status}
    </PanelSection>}
    {game ? <>
      <PanelSection>
        <PanelSectionRow>
          <Focusable flow-children="horizontal" style={{display:"flex", alignItems:"center", gap:8, width:"100%", marginBottom:8}}>
            <strong style={{flex:1, minWidth:0, overflowWrap:"anywhere"}}>{game.name}</strong>
            {!archived && <DialogButton disabled={disabled} style={iconStyle}
              aria-label={t.create} onOKActionDescription={t.create} onClick={() => run("backup")}>
              <FaSave size={16} title={t.create}/>
            </DialogButton>}
            {!!result.versions?.length && <DialogButton disabled={busy} style={iconStyle}
              aria-label={t.clear} onOKActionDescription={t.clear}
              onClick={() => showModal(<ConfirmModal strCancelButtonText={t.cancel}
                strTitle={t.clearTitle}
                strDescription={t.clearBody.replace("{count}", String(result.versions!.length)).replace("{game}", () => game.name)}
                strOKButtonText={t.clear} onOK={() => void run("delete_all")}/>)}>
              <FaTrashAlt size={16} title={t.clear} color="#ff8989"/>
            </DialogButton>}
          </Focusable>
        </PanelSectionRow>
        {result.blocked && <div>{t.closeGame}</div>}
      </PanelSection>
      <PanelSection title={(archived ? t.saved : t.versions) + (result.versions ? " (" +
        (view.selected.length ? visible.length + "/" : "") + result.versions.length + ")" : "")}>
        {!!result.versions?.length && <>
          <PanelSectionRow>
            <VersionPicker events={refreshEvents} title={t.status} label={filterLabel} multiple
              options={([ "all", ...kinds ] as const).map(k => ({
                id:k, label:k === "all" ? t.allStatuses : t[k],
                checked:k === "all" ? !selected.length : selected.includes(k),
                choose:() => setView(old => ({...old,selected:k === "all" ? [] : toggleKind(old.selected,k)}))
              }))}/>
          </PanelSectionRow>
          <PanelSectionRow>
            <div style={{width:"100%", padding:"12px 0"}}>
              <ToggleField label={t.groupStatus} checked={view.grouped} onChange={grouped => setView({...view,grouped})}/>
            </div>
          </PanelSectionRow>
          <PanelSectionRow>
            <Focusable flow-children="row" style={{display:"flex", gap:6, alignItems:"center", marginBottom:10}}>
              <div style={{flex:1,minWidth:0}}>
                <VersionPicker events={refreshEvents} title={t.sortBy} label={sortLabels[view.sort]}
                  options={(["date","size","kind"] as const).map(key => ({
                    id:key, label:sortLabels[key], checked:view.sort === key,
                    choose:() => setView(old => ({...old,sort:key}))
                  }))}/>
              </div>
              {[false,true].map(desc => {
                const label = desc ? t.descending : t.ascending;
                const chosen = view.descending === desc;
                return <DialogButton key={label} aria-label={label} onOKActionDescription={label} aria-pressed={chosen}
                  style={{...iconStyle, background:chosen ? "#fff" : undefined, color:chosen ? "#0e141b" : undefined}}
                  onClick={() => setView({...view,descending:desc})}>{desc ? "↓" : "↑"}</DialogButton>;
              })}
            </Focusable>
          </PanelSectionRow>
          {!visible.length && <div role="status">{t.noVersions}</div>}
        </>}
        {result.versions?.length === 0 && t.empty}
        {visible.map((v,index) => {
          const source = kind(v);
          const Icon = statusIcons[source];
          const label = t[source];
          const heading = view.grouped && (!index || kind(visible[index-1]) !== source);
          const timestamp = date(v);
          const size = Math.ceil(v.size / 1024) + " " + t.kb;
          return <PanelSectionRow key={v.id}>
            {heading && <div style={{margin:"10px 0 6px",fontWeight:600}}>{label}</div>}
            <Focusable flow-children="horizontal" style={{display:"flex", width:"100%", gap:8, alignItems:"stretch", marginBottom:8}}>
              <DialogButton disabled={disabled || v.damaged} onOKActionDescription={t.restore}
                style={{flex:1, minWidth:0, textAlign:"left", padding:"9px 10px", whiteSpace:"normal", lineHeight:1.35}}
                onClick={() => showModal(<ConfirmModal strCancelButtonText={t.cancel} strTitle={t.restoreTitle}
                  strDescription={game.name + " • " + timestamp + ". " + t.restoreBody}
                  strOKButtonText={t.restore} onOK={() => void run("restore", v)}/>)}>
                <div style={{display:"flex", alignItems:"center", flexWrap:"wrap", gap:"4px 12px", fontSize:14}}>
                  <span>{timestamp}</span>
                  <span style={{fontSize:12, opacity:0.85, whiteSpace:"nowrap"}}>{size}</span>
                  <span style={{display:"inline-flex", alignItems:"center", gap:6, fontSize:13,
                    flexBasis:surface === "decky" ? "100%" : "auto"}}>
                    <Icon size={14} aria-hidden="true"/>{label}
                  </span>
                </div>
              </DialogButton>
              <DialogButton disabled={busy} aria-label={t.deleteBackup + " — " + timestamp}
                onOKActionDescription={t.deleteBackup} style={{...iconStyle, width:40, minWidth:40, height:"auto"}}
                onClick={() => showModal(<ConfirmModal strCancelButtonText={t.cancel} strTitle={t.deleteTitle}
                  strDescription={game.name + " • " + timestamp + ". " + t.deleteBody}
                  strOKButtonText={t.remove} onOK={() => void run("delete", v)}/>)}>
                <FaTrashAlt size={15} title={t.deleteBackup}/>
              </DialogButton>
            </Focusable>
          </PanelSectionRow>;
        })}
      </PanelSection>
    </> : <>
      {surface === "menu" && <div style={{marginBottom:12}}>
        <TextField label={t.searchGames} value={gameQuery} onChange={event => setGameQuery(event.target.value)} />
      </div>}
      {query && result.games && !games.length && <div role="status" style={{padding:"12px 0", opacity:0.75}}>
        {t.noMatches}
      </div>}
      {(!query || active.length > 0) && <PanelSection title={t.active}>
        {active.length ? active.map(row) : result.games && t.noActive}
      </PanelSection>}
      {(!query || installed.length > 0) && <PanelSection title={t.installed}>
        {installed.map(row)}
        {result.games && !games.some(g=>g.installed) && t.noGames}
      </PanelSection>}
      {!!archives.length && <PanelSection title={t.archives}>{archives.map(row)}</PanelSection>}
      {!!history.length && <PanelSection title={t.history}>{history.map(row)}</PanelSection>}
      {surface === "decky" && result.games && <PanelSection title={t.menuSettings}>
        <PanelSectionRow>
          <ToggleField label={t.showOverlay} disabled={busy} checked={!!result.gameMenu}
            onChange={value => toggleMenu("game_menu", value)} />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField label={t.showMain} disabled={busy} checked={!!result.steamMenu}
            onChange={value => toggleMenu("steam_menu", value)} />
        </PanelSectionRow>
        {result.steamMenu && <PanelSectionRow>
          <DropdownItem label={t.position} selectedOption={position}
            rgOptions={Array.from({length:9}, (_, i) => ({data:i+1, label:String(i+1)}))}
            onChange={({data}) => {
              try { setPosition(data); changePosition(data); }
              catch { setMessage("errMenu"); }
            }} />
        </PanelSectionRow>}
        {message === "errMenu" && <div role="alert">{t.errMenu}</div>}
      </PanelSection>}
      {surface === "decky" && result.limit !== undefined && <PanelSection title={t.settings}>
        <PanelSectionRow>
          <ToggleField label={t.auto}
            checked={!!result.autoBackup} disabled={busy} onChange={setAutoBackup} />
        </PanelSectionRow>
        <PanelSectionRow>
          <SliderField label={`${t.limit}: ${limit ?? result.limit}`} min={1} max={100} step={1}
            value={limit ?? result.limit} onChange={setLimit} />
        </PanelSectionRow>
        <div style={{fontSize:13, opacity:0.8}}>{t.hint}</div>
        {limit !== undefined && limit !== result.limit && <PanelSectionRow>
          <DialogButton disabled={busy} onClick={() => run("limit")}>{t.apply}</DialogButton>
        </PanelSectionRow>}
        <PanelSectionRow>
          <DropdownItem label={t.pluginLanguage} description={t.languageHint}
            disabled={busy} selectedOption={preference}
            rgOptions={[
              {data:"system", label:t.systemLanguage},
              {data:"ru", label:"Русский"},
              {data:"uk", label:"Українська"},
              {data:"en", label:"English"}
            ]}
            onChange={option => changeLanguage(option.data)} />
        </PanelSectionRow>
        {message && message !== "errMenu" && <div role="status">{errorText(t, message)}</div>}
      </PanelSection>}
    </>}
  </>;
}

function SavesPopup({initial, closeModal}: {initial?:MenuTarget; closeModal?:()=>void}) {
  const [events] = useState(() => new PanelEvents());
  function cancelPopup() {
    if (!events.consumeBack()) closeModal?.();
  }
  return <ModalRoot closeModal={cancelPopup} onCancel={cancelPopup} bAllowFullSize modalClassName="nexus-saves-popup">
    <style>{`
      .nexus-saves-popup > .ModalPosition_Content {
        width: 100vw;
        max-width: 100vw;
        height: 100vh;
        max-height: 100vh;
        box-sizing: border-box;
      }
      .nexus-saves-popup .DialogContentTransition,
      .nexus-saves-popup .DialogContent.DialogContentFullSize,
      .nexus-saves-popup .DialogContentFullSize > .DialogContent_InnerWidth {
        width: 100%;
        max-width: none;
        height: 100%;
        max-height: 100%;
        min-height: 0;
        box-sizing: border-box;
      }
      .nexus-saves-popup .nexus-saves-page {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 0;
        box-sizing: border-box;
        padding: 16px 20px 0;
      }
      .nexus-saves-popup .nexus-saves-list {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        margin-top: 12px;
        padding-bottom: 24px;
        scroll-padding-bottom: 60px;
      }
      .nexus-saves-popup .nexus-saves-list,
      .nexus-saves-popup .nexus-saves-list > div {
        width: 100%;
        max-width: none;
        box-sizing: border-box;
      }
    `}</style>
    <div className="nexus-saves-page">
      <PluginTitle refreshEvents={events} popup/>
      <div className="nexus-saves-list">
        <Content initial={initial} refreshEvents={events} surface={initial ? "overlay" : "menu"}/>
      </div>
    </div>
  </ModalRoot>;
}

const route = "/nexus-game-saves-popup";
export default definePlugin(() => {
  let disposed = false;
  let popup: ShowModalResult | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function openPopup(initial?:MenuTarget) {
    if (disposed || popup || timer !== undefined) return;
    Navigation.CloseSideMenus();
    timer = setTimeout(() => {
      timer = undefined;
      const opened = showModal(<SavesPopup initial={initial}/>, undefined, {bNeverPopOut:true});
      popup = opened;
      void opened.ClosedPromise.finally(() => { if (popup === opened) popup = undefined; });
    }, 100);
  }
  function MenuRoute() {
    useEffect(() => {
      Navigation.NavigateBack();
      openPopup();
    }, []);
    return null;
  }
  routerHook.addRoute(route, MenuRoute, {exact:true});
  const removeMain = installSteamMainMenuEntry(route, <FaSave/>, () => steamMenuVisible,
    createRunningMenuPatch(openPopup));
  const removeStandalone = installStandalone(openPopup);
  void request("menu_settings", "", "").then(data => {
    if (disposed) return;
    if (data.language) applyLanguage(data.language);
    applyMenus(data);
  }).catch(error => console.warn("Nexus Game Saves menu", error));
  return {
    name: "Nexus Game Saves", titleView: <PluginTitle/>,
    content: <Content surface="decky"/>, icon: <FaSave/>,
    onDismount() {
      disposed = true;
      clearTimeout(timer);
      popup?.Close();
      enableOverlay(false);
      steamMenuVisible = false;
      removeMain();
      removeStandalone();
      routerHook.removeRoute(route);
    }
  };
});
