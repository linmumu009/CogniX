'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const i18n = require('../renderer/localization.js');

test('system language selects a supported locale and an unknown preference retains Chinese', () => {
  assert.equal(i18n.resolve('system',['ja','zh-Hans-CN','en']), 'zh-CN');
  assert.equal(i18n.resolve('system',['en-GB','zh-CN']), 'en');
  assert.equal(i18n.resolve('system','zh-TW'), 'zh-CN');
  assert.equal(i18n.resolve('system','fr-FR'), 'en');
  assert.equal(i18n.resolve('en','zh-CN'), 'en');
  assert.equal(i18n.resolve(undefined,'en-US'), 'zh-CN');
});

test('localizes catalog failures without translating arbitrary upstream text', () => {
  i18n.setLanguage('en');
  assert.equal(i18n.t('发送消息'),'Send message');
  assert.equal(i18n.t('将 {branch} 推送到 {remote}','Push {branch} to {remote}',
    {branch:'取消$&{remote}',remote:'新建对话'}),'Push 取消$&{remote} to 新建对话');
  assert.equal(i18n.errorMessage('发送消息'),'发送消息');
  assert.equal(i18n.errorMessage('401 ABC 模型'),'401 ABC 模型');
  assert.equal(i18n.errorMessage('无法连接模型目录，请检查网络和 API 地址后重试。'),
    'Cannot reach the model catalog. Check the network and API URL, then retry.');
  const registrationError = 'OpenAI 未接受本次登录的应用注册（HTTP 401，invalid_client）。请重新登录。';
  assert.equal(i18n.errorMessage(registrationError),
    'OpenAI rejected the app registration for this sign-in (HTTP 401, invalid_client). Sign in again.');
  assert.equal(i18n.errorMessage('ChatGPT 登录凭据兑换失败（HTTP 400）。请重新登录。'),
    'The ChatGPT sign-in token exchange failed (HTTP 400). Sign in again.');
  i18n.setLanguage('zh-CN');
  assert.equal(i18n.t('发送消息'),'发送消息');
  assert.equal(i18n.errorMessage(registrationError),registrationError);
});
