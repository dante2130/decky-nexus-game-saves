import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import {readFileSync} from 'node:fs';

const src = readFileSync('src/index.tsx','utf8');
const part = (a,b) => src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
const code = ts.transpileModule(
  part('class PanelEvents','const quickAccess') +
  part('function VersionPicker','function Content(') +
  part('function SavesPopup','const route ='), {
  compilerOptions:{target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.React,jsxFactory:'element'}
}).outputText;

for (const multiple of [true,false]) {
  for (const action of ['gamepad','escape','header','modal','choose']) {
    test((multiple?'status':'sort')+' picker keeps game open on '+action,()=>{
      let expanded=false, time=1000, focus='', closed=false, chosen=false, events;
      const refs=[];
      const ui=vm.runInNewContext(code+';({VersionPicker,SavesPopup,PanelEvents})',{
        EventTarget,performance:{now:()=>time},
        useState:value=>typeof value==='function'?[events]:[expanded,v=>{expanded=v;}],
        useRef:()=>refs.shift(), useEffect:fn=>fn(),
        ModalRoot:'modal',PluginTitle:'title',Content:'content',FaChevronDown:'icon',
        DialogButton:'button',Focusable:'group',
        element:(type,props,...children)=>({type,props,children})
      });
      events=new ui.PanelEvents();
      const modal=ui.SavesPopup({closeModal:()=>{closed=true;}});
      const draw=()=>{
        for(const name of ['trigger','option']) refs.push({current:{focus:()=>{focus=name;}}});
        return ui.VersionPicker({events,label:'Date',title:'Filter',multiple,
          options:[{id:'one',label:'One',checked:false,choose:()=>{chosen=true;}}]});
      };
      draw().children[0].props.onClick();
      const tree=draw();
      assert.ok(expanded);
      assert.equal(focus,'option');
      const option=tree.children[1].children[0][0];
      if(action==='choose'){
        option.props.onClick();
        assert.ok(chosen);
        assert.equal(expanded,multiple);
        if(multiple) modal.props.onCancel();
      } else if(action==='header') assert.ok(events.consumeBack());
      else if(action==='modal') modal.props.onCancel();
      else {
        const event=new Event('keydown',{cancelable:true});
        if(action==='gamepad') option.props.onCancelButton(event);
        else tree.props.onKeyDownCapture(Object.assign(event,{key:'Escape'}));
        assert.ok(event.defaultPrevented && event.cancelBubble);
      }
      modal.props.onCancel();
      assert.equal(closed,false);
      assert.equal(expanded,false);
      assert.equal(focus,'trigger');
      time+=500;
      modal.props.onCancel();
      assert.equal(closed,true);
    });
  }
}
