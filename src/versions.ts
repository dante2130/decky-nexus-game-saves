export type Version = {id:string; size:number; damaged?:boolean; onExit?:boolean; auto:boolean};
export const kinds = ["manual", "exit", "beforeRestore", "damaged"] as const;
export type Kind = typeof kinds[number];
export type View = {selected:Kind[]; sort:"date"|"size"|"kind"; descending:boolean; grouped:boolean};
export const defaultView:View = {selected:[], sort:"date", descending:true, grouped:false};

export function kind(v:Version):Kind {
  return v.damaged ? "damaged" : v.onExit ? "exit" : v.auto ? "beforeRestore" : "manual";
}

export function toggleKind(selected:Kind[], value:Kind) {
  const next = selected.includes(value) ? selected.filter(k => k !== value) : [...selected,value];
  return next.length === kinds.length ? [] : next;
}

export function visibleVersions(versions:Version[], view:View, labels:Record<Kind,string>, locale:string) {
  const direction = view.descending ? -1 : 1;
  const compareKind = (a:Version,b:Version) => labels[kind(a)].localeCompare(labels[kind(b)],locale);
  return versions.filter(v => !view.selected.length || view.selected.includes(kind(v))).sort((a,b) => {
    if (view.grouped && view.sort !== "kind") {
      const group = compareKind(a,b);
      if (group) return group;
    }
    const date = a.id.localeCompare(b.id);
    const order = view.sort === "date" ? date : view.sort === "size" ? a.size-b.size : compareKind(a,b);
    return direction * order || -date;
  });
}
