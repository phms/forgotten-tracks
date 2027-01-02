const test = require('node:test');
const assert = require('node:assert');
const { parse, short } = require('../clientid.js');

const ID = '123456789012-abcdef0123456789abcdef0123456789.apps.googleusercontent.com';

test('aceita o Client ID e limpa espaços, aspas e maiúsculas', () => {
  assert.equal(parse(ID), ID);
  assert.equal(parse(`  ${ID}\n`), ID);
  assert.equal(parse(`"${ID}"`), ID);
  assert.equal(parse(ID.toUpperCase()), ID);
  assert.equal(parse('123456789012.apps.googleusercontent.com'), '123456789012.apps.googleusercontent.com');
});

test('recusa vazio, texto qualquer e ID incompleto', () => {
  assert.throws(() => parse('   '), /Cole o seu Client ID/);
  assert.throws(() => parse(null), /Cole o seu Client ID/);
  assert.throws(() => parse('fulano@example.com'), /não parece um Client ID/);
  assert.throws(() => parse('123456789012-abcdef'), /não parece um Client ID/);
  assert.throws(() => parse(`${ID}.example.com`), /não parece um Client ID/);
});

test('avisa quando a pessoa cola a chave secreta, sem repetir o valor', () => {
  assert.throws(() => parse('GOCSPX-exemplo'), (e) => /chave secreta/.test(e.message) && !e.message.includes('exemplo'));
});

test('mostra só um pedaço do ID salvo', () => {
  assert.equal(short(ID), '123456789012…6789');
  assert.equal(short('123456789012.apps.googleusercontent.com'), '123456789012');
});
