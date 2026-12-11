'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
  const document = new EventTarget(), modal = {open:true};
  const buttons = new Map(), used = [];
  let signIn, catalog, observer, cancelled=0, disconnected=0;
  const entry = (revision='first') => ({id:'qwen:subscription',revision,name:'Qwen Plus / Pro',models:[{id:'model-'+revision}]});
  function element(tag,cls,textContent='') {
    return {tag,cls,textContent,children:[],dataset:{},isConnected:true,
      append(...nodes) {this.children.push(...nodes);},setAttribute(key,value) {this[key]=value;},
      closest() {return null;},focus() {document.activeElement=this;}};
  }
  const client = {
    signIn() {signIn=Promise.withResolvers();return signIn.promise;},
    async cancel() {cancelled++;signIn.reject(new Error('cancelled'));},
    async disconnect(revision) {assert.equal(revision,catalog.revision);disconnected++;catalog=undefined;},
  };
  const body=element('div'), context={document,$:()=>modal,api:{qwenSubscription:client},uiText:(_zh,en)=>en,element,
    button:(label,cls,click) => {const node=element('button',cls,label);node.click=click;buttons.set(label,node);return node;},
    MutationObserver:class {constructor(callback) {observer=callback;} observe() {} disconnect() {}},
    enabledModels:row=>row?.models || [],providerError:error=>error.message,chatConnection:()=>catalog,
    refreshProviderConnections:async()=>{},selected:()=>null};
  vm.runInNewContext(readFileSync(path.join(__dirname,'../renderer/qwen-subscription.js'),'utf8'),context);
  context.mountQwenSubscription(body,route=>{used.push({...route});return true;});
  const panel=body.children[0], feedback=panel.children.find(node=>node.role==='status');
  return {buttons,feedback,used,entry,
    succeed() {catalog=entry();signIn.resolve();},
    fail(message) {signIn.reject(new Error(message));},
    close() {modal.open=false;observer();},
    cancelCount:()=>cancelled,disconnectCount:()=>disconnected,
    catalogChanged(row) {catalog=row;document.dispatchEvent(new Event('cognix-providers-changed'));}};
}

test('Qwen subscription sign-in selects the activated model and disconnects only after confirmation',async () => {
  const ui=fixture(), button=name=>ui.buttons.get(name);
  assert.equal(button('Chat with this account').hidden,true);
  const signing=button('Sign in with Qwen subscription').click();
  assert.equal(button('Cancel sign-in').hidden,false);
  ui.succeed();await signing;
  assert.equal(button('Sign in with Qwen subscription').hidden,true);
  await button('Chat with this account').click();
  assert.deepEqual(ui.used,[{harness:'qwen',providerId:'qwen:subscription',providerRevision:'first',model:'model-first'}]);
  button('Disconnect').click();
  button('Cancel').click();
  assert.equal(ui.disconnectCount(),0);
  button('Disconnect').click();
  await button('Confirm disconnect').click();
  assert.equal(ui.disconnectCount(),1);
  assert.equal(button('Sign in with Qwen subscription').hidden,false);
  assert.equal(button('Chat with this account').hidden,true);
});

test('cancellation, dismissal and timeout leave Qwen sign-in available without selecting a route',async () => {
  for (const outcome of ['cancel','dismiss','timeout']) {
    const ui=fixture(), login=ui.buttons.get('Sign in with Qwen subscription');
    const signing=login.click();
    if (outcome==='cancel') await ui.buttons.get('Cancel sign-in').click();
    else if (outcome==='dismiss') {ui.close();ui.close();}
    else ui.fail('Subscription authorization timed out');
    await signing;
    assert.equal(ui.cancelCount(),outcome==='timeout' ? 0 : 1);
    assert.equal(login.hidden,false);
    assert.equal(ui.feedback.dataset.state,outcome==='timeout' ? 'error' : 'info');
    assert.deepEqual(ui.used,[]);
  }
});

test('a subscription replaced in another window invalidates a pending disconnect confirmation',async () => {
  const ui=fixture();
  ui.catalogChanged(ui.entry());
  ui.buttons.get('Disconnect').click();
  ui.catalogChanged(ui.entry('second'));
  await ui.buttons.get('Confirm disconnect').click();
  assert.equal(ui.disconnectCount(),0);
  await ui.buttons.get('Chat with this account').click();
  assert.equal(ui.used[0].providerRevision,'second');
  assert.equal(ui.used[0].model,'model-second');
});
