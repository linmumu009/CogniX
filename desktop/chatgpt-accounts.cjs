'use strict';

const {randomUUID} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');

const apiBase = 'https://api.openai.com/v1';
const connectionId = () => 'chatgpt:' + randomUUID();

// The window receives display metadata. Only the selected Codex process gets
// an access token; refresh/ID tokens and registration records stay here.
class ChatGPTAccounts {
  constructor(filename, encryption, oauth, onChanged = () => {}) {
    this.file = new JsonFile(filename);
    this.encryption = encryption;
    this.oauth = oauth;
    this.onChanged = onChanged;
    this.pending = Promise.resolve();
    this.attempt = null;
  }

  async data() {
    const data = await this.file.read();
    if (data === null) return {hostId:'urn:uuid:'+randomUUID(), active:null, welcomed:false, accounts:[]};
    if (!Array.isArray(data.accounts) || typeof data.hostId !== 'string') throw new Error('ChatGPT 账号配置损坏。');
    return data;
  }

  serial(operation) {
    const task = this.pending.then(async () => operation(await this.data()));
    this.pending = task.catch(() => {});
    return task;
  }

  get(data, id) {
    const account = data.accounts.find(row => row.id === id);
    if (!account) throw new Error('找不到该 ChatGPT 账号，请重新选择连接。');
    return account;
  }

  vault() {
    if (!this.encryption.isEncryptionAvailable() ||
        (process.platform === 'linux' && this.encryption.getSelectedStorageBackend?.() === 'basic_text')) {
      throw new Error('无法使用系统凭据保护，请先解锁系统密钥库。');
    }
    return this.encryption;
  }

  unlock(row) {
    if (!row.secret) throw new Error('请重新连接该 ChatGPT 账号。');
    const vault = this.vault();
    try { return JSON.parse(vault.decryptString(Buffer.from(row.secret, 'base64'))); }
    catch { throw new Error('无法解锁 ChatGPT 凭据，请重新登录。'); }
  }

  protect(row, grant) {
    row.secret = this.vault().encryptString(JSON.stringify(grant)).toString('base64');
    row.clientId = grant.clientId;
    row.issuer = grant.issuer;
    row.subject = grant.subject;
    row.email = grant.email || '';
    row.workspace = grant.workspace || '';
  }

  view(data) {
    const accounts = data.accounts.map((row, index) => ({
      id:row.id, name:'ChatGPT · '+(row.email || '账号 '+(index + 1))+' · '+(row.workspace || '连接 '+(index + 1)),
      workspace:row.workspace, email:row.email, connected:Boolean(row.secret),
      authMethod:'chatgpt', authState:row.secret ? 'connected' : 'signed-out',
      catalogState:row.secret ? row.catalogState || 'ready' : 'unavailable',
      models:row.secret && Array.isArray(row.models) ? row.models : [],
      revision:row.revision, kind:'chatgpt', protocol:'openai-responses',baseUrl:apiBase,harnesses:['codex'],
    }));
    const active = accounts.some(row => row.id === data.active && row.connected)
      ? data.active : accounts.find(row => row.connected)?.id || null;
    return {active,accounts};
  }

  // Read the committed snapshot without waiting for a model request in the write queue.
  async list() { return this.view(await this.data()); }

  async publish(data) {
    await this.file.write(data);
    this.onChanged();
  }

  async clearAuthorization(data,row) {
    delete row.secret;
    delete row.catalogState;
    row.models = [];
    row.revision = randomUUID();
    if (data.active === row.id) data.active = data.accounts.find(item => item.secret)?.id || null;
    await this.publish(data);
  }

  cancel(owner) {
    if (this.attempt && (owner === undefined || owner === this.attempt.owner)) this.attempt.controller.abort();
  }

  async signIn(id, owner, onPhase = () => {}) {
    if (this.attempt) throw new Error('已有账号正在登录，请先完成或取消。');
    const attempt = {id,owner,controller:new AbortController()};
    this.attempt = attempt;
    try {
      const prepared = await this.serial(async data => {
        this.vault();
        const row = id ? this.get(data, id) : null;
        const previous = row ? {clientId:row.clientId,issuer:row.issuer,subject:row.subject,email:row.email} : undefined;
        if (row?.secret) {
          // A damaged encrypted record can still be repaired by signing in.
          try { previous.idToken = this.unlock(row).idToken; } catch {}
        }
        await this.file.write(data); // Persist the stable host identifier before opening the browser.
        return {previous, registrationId:row ? row.clientId : data.pendingRegistration,
          hostId:data.hostId, signal:attempt.controller.signal};
      });
      // Only the public registration survives an interrupted first connection.
      // Each authorize call creates its own browser state, PKCE verifier and code.
      const onRegistration = async clientId => {
        if (id) return;
        await this.serial(async data => {
          if (prepared.signal.aborted || this.attempt !== attempt) throw new Error('已取消登录。');
          data.pendingRegistration = clientId;
          await this.file.write(data);
          prepared.registrationId = clientId;
        });
      };
      let grant;
      for (let round = 0; ; round++) {
        if (prepared.signal.aborted) throw new Error('已取消登录。');
        try {
          onPhase('browser');
          grant = await this.oauth.authorize({...prepared,onRegistration,onCallback:() => onPhase('callback')});
          break;
        } catch (error) {
          if (round === 0 && error.code === 'exchange_grant' && prepared.registrationId) continue;
          if (!id && prepared.registrationId && ['exchange_client','registration_client','cancelled'].includes(error.code)) {
            await this.serial(async data => {
              if (data.pendingRegistration === prepared.registrationId) {
                delete data.pendingRegistration;
                await this.file.write(data);
              }
            });
          }
          throw error;
        }
      }
      onPhase('saving');
      const profile = await this.serial(async data => {
        if (attempt.controller.signal.aborted) throw new Error('已取消登录。');
        let row = id ? this.get(data, id) : data.accounts.find(item => item.clientId === grant.clientId);
        if (row && (row.subject !== grant.subject || row.issuer !== grant.issuer || row.clientId !== grant.clientId))
          throw new Error('账号或工作区与原连接不符。');
        if (!row) {
          row = {id:connectionId(), models:[], revision:randomUUID()};
          data.accounts.push(row);
        }
        this.protect(row, grant);
        if (!id && data.pendingRegistration === grant.clientId) delete data.pendingRegistration;
        row.models = [];
        row.catalogState = 'unloaded';
        data.active = row.id;
        const welcome = !data.welcomed;
        data.welcomed = true;
        await this.publish(data);
        return {id:row.id,welcome};
      });
      onPhase('saved');
      try { await this.refreshModels(profile.id); }
      catch (error) {
        if (error.code === 'reauth') throw error;
        return {...profile, catalogError:error.message};
      }
      return profile;
    } finally { if (this.attempt === attempt) this.attempt = null; }
  }

  async grant(data, row, force = false) {
    let grant = this.unlock(row);
    const now = Date.now();
    if (!force && (Number(grant.expiresAt) > now+60000 ||
        Number(grant.earliestRefreshAt) > now && Number(grant.expiresAt) > now)) return grant;
    try { grant = await this.oauth.refresh(grant); }
    catch (error) {
      if (error.code === 'reauth') await this.clearAuthorization(data,row);
      throw error;
    }
    this.protect(row, grant);
    // Refresh tokens rotate. Commit the replacement before any catalog/inference request.
    await this.file.write(data);
    return grant;
  }

  refreshModels(id) {
    return this.serial(async data => {
      const row = this.get(data,id);
      try {
        let grant = await this.grant(data,row);
        try {row.models = await this.oauth.models(grant);}
        catch (error) {
          if (error.code !== 'reauth') throw error;
          // A 401 invalidates the old catalog while a replacement token is requested.
          row.models = [];
          row.catalogState = 'unloaded';
          await this.publish(data);
          grant = await this.grant(data,row,true);
          row.models = await this.oauth.models(grant);
        }
      } catch (error) {
        if (row.secret) {
          if (error.code === 'reauth') await this.clearAuthorization(data,row);
          else {
            if (error.code === 'permission') row.models = [];
            row.catalogState = 'error';
            await this.publish(data);
          }
        }
        throw error;
      }
      row.catalogState = 'ready';
      await this.publish(data);
      return row.models;
    });
  }

  resolve(id, model) {
    return this.serial(async data => {
      const row = this.get(data,id);
      if (!row.secret) throw new Error('请重新连接该 ChatGPT 账号。');
      const modelInfo = row.models?.find(item => item.id === model);
      if (!modelInfo) throw new Error('请刷新账号模型并重新选择。');
      const grant = await this.grant(data,row);
      return {kind:'chatgpt',id,model,modelInfo,revision:row.revision,protocol:'openai-responses',baseUrl:apiBase,apiKey:grant.accessToken};
    });
  }

  select(id) {
    return this.serial(async data => {
      const row = this.get(data,id);
      if (!row.secret) throw new Error('请先连接这个账号。');
      if (data.active !== id) {data.active = id; await this.publish(data);}
    });
  }

  async disconnect(id) {
    if (this.attempt?.id === id) this.cancel();
    const grant = await this.serial(async data => {
      const row = this.get(data,id);
      let grant;
      if (row.secret) {
        try { grant = this.unlock(row); } catch {}
      }
      await this.clearAuthorization(data,row);
      return grant;
    });
    if (grant) {
      try { await this.oauth.revoke(grant); return {revoked:true}; } catch {}
    }
    return {revoked:false};
  }
}

module.exports = {ChatGPTAccounts};
