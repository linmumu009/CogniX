// The Windows Electron distribution is packaged separately from npm dependencies.
// Declare only the sandboxed preload functions used by this file.
declare module 'electron' {
  export const contextBridge: {exposeInMainWorld(key:string,value:unknown):void};
  export const ipcRenderer: {
    invoke(channel:string,...args:unknown[]):Promise<any>;
    send(channel:string,...args:unknown[]):void;
    on(channel:string,listener:(event:unknown,...args:any[])=>void):void;
    off(channel:string,listener:(event:unknown,...args:any[])=>void):void;
  };
}
