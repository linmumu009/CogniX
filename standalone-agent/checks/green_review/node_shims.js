// No real process, filesystem, event bus or executable commands are attached.
class EventEmitter {
  constructor(){ this.events=new Map(); }
  on(key,fn){
    if(!this.events.has(key)) this.events.set(key,[]);
    this.events.get(key).push(fn);
    return this;
  }
  emit(key,...args){
    const listeners=this.events.get(key)||[];
    for(const fn of listeners) fn.apply(this,args);
    return listeners.length>0;
  }
  listenerCount(key){return (this.events.get(key)||[]).length;}
}
const path={
  extname(s){const file=s.split('/').pop();return file.includes('.')?file.slice(file.lastIndexOf('.')):'';},
  basename(s,ext){const name=s.split('/').pop();return ext&&name.endsWith(ext)?name.slice(0,-ext.length):name;}
};
const process={env:{},stdout:{write(){}},stderr:{write(){}},argv:['node','example'],
  execArgv:[],exit(){throw Error('unexpected exit');}};
module.exports={EventEmitter,path,process,stripVTControlCharacters:s=>s,childProcess:{},fs:{}};
