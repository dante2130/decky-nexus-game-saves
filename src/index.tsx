import { createRunningMenuPatch, enableOverlay, installStandalone, type MenuTarget } from "./game-menu";
import { getPosition, setPosition, installSteamMainMenuEntry } from "./steam-main-menu";
import { callable, definePlugin, routerHook } from "@decky/api";
import { Focusable, TextField, Navigation, ModalRoot, type ShowModalResult, DropdownItem, ToggleField, SliderField, PanelSection, PanelSectionRow, DialogButton, ConfirmModal, showModal } from "@decky/ui";
import { applyLanguage, errorText, useLanguage, type Preference } from "./i18n";
import { useEffect, useState } from "react";
import { FaArrowLeft, FaCheck, FaHourglassHalf, FaSave, FaSyncAlt } from "react-icons/fa";

type Game = {backupCount: number; lastBackupMs: number | null; id: string; name: string; cover?: string; installed: boolean; archived?: boolean; active: boolean};
type Version = {id: string; size: number; damaged?: boolean; onExit?: boolean; auto: boolean};
type Result = {steamMenu?:boolean; gameMenu?:boolean; language?: Preference; autoBackup?: boolean; archived?: boolean; limit?: number; games?: Game[]; versions?: Version[]; blocked?: boolean; error?: string};
const request = callable<[string,string,string], Result>("request");
class PanelEvents extends EventTarget {
  navigation = {detail:false, busy:false};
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

function Content({initial, refreshEvents = quickAccess, surface}: {
  initial?: MenuTarget; refreshEvents?: PanelEvents; surface: "decky" | "menu" | "overlay";
}) {
  const [quick, setQuick] = useState<{id:string; pending?:boolean; error?:string}>();
  useEffect(() => {
    if (!quick || quick.pending) return;
    const timer = setTimeout(() => setQuick(undefined), quick.error ? 7000 : 3000);
    return () => clearTimeout(timer);
  }, [quick]);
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
    const back = () => open();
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
      <PanelSection title={game.name}>
        {result.blocked && <div>{t.closeGame}</div>}
        {!archived && <PanelSectionRow><DialogButton disabled={disabled} style={{marginBottom:result.versions?.length ? 10 : 0}} onClick={() => run("backup")}>{t.create}</DialogButton></PanelSectionRow>}
        {!!result.versions?.length && <PanelSectionRow>
          <DialogButton disabled={busy} onClick={() => showModal(<ConfirmModal strCancelButtonText={t.cancel}
            strTitle={t.clearTitle}
            strDescription={t.clearBody.replace("{count}", String(result.versions!.length)).replace("{game}", () => game.name)}
            strOKButtonText={t.clear} onOK={() => void run("delete_all")}/>)}>
            {t.clear} ({result.versions.length})
          </DialogButton>
        </PanelSectionRow>}
      </PanelSection>
      <PanelSection title={archived ? t.saved : t.versions}>
        {result.versions?.length === 0 && t.empty}
        {result.versions?.map(v => <PanelSectionRow key={v.id}>
          <DialogButton disabled={disabled || v.damaged} style={{width:"100%",lineHeight:1.5,padding:"8px 0"}}
            onClick={() => showModal(<ConfirmModal strCancelButtonText={t.cancel} strTitle={t.restoreTitle}
              strDescription={game.name + " • " + date(v) + ". " + t.restoreBody}
              strOKButtonText={t.restore} onOK={() => void run("restore", v)}/>)}>
            {date(v)}<br/><small>{v.damaged ? t.damaged : v.onExit ? t.exit : v.auto ? t.beforeRestore : t.manual} · {Math.ceil(v.size/1024)} {t.kb}</small>
          </DialogButton>
          <DialogButton disabled={busy} style={{width:"100%", marginTop:8, marginBottom:10, fontSize:13}}
            onClick={() => showModal(<ConfirmModal strCancelButtonText={t.cancel} strTitle={t.deleteTitle}
              strDescription={game.name + " • " + date(v) + ". " + t.deleteBody}
              strOKButtonText={t.remove} onOK={() => void run("delete", v)}/>)}>
            {t.deleteBackup}
          </DialogButton>
        </PanelSectionRow>)}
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
  return <ModalRoot closeModal={closeModal} onCancel={closeModal} bAllowFullSize modalClassName="nexus-saves-popup">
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
