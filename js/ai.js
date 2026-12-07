/* 희곡타자기 — AI 연결 모듈
   에디터는 AI 없이도 전부 동작해요. 이 파일은 "어떤 AI에 보낼지"만 맡아요.
   새 공급자를 붙이려면 PROVIDERS에 { label, fields, stream(prompt, cfg, opts) } 하나만 더하면 돼요.
   stream은 opts.onText(전체 글)를 여러 번 부르고, 마지막 전체 글을 돌려줘요. */
(function () {
  'use strict';
  const KEY = 'hgtw.ai';
  let claudeSample = null; // Claude 안에서 열렸을 때 페이지가 넣어 줘요

  async function sse(res, pick, onText) {
    if (!res.ok) { let m = ''; try { m = (await res.json()).error?.message || ''; } catch (e) {} const err = new Error(m || ('HTTP ' + res.status)); err.status = res.status; throw err; }
    const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '', text = '';
    for (;;) {
      const { value, done } = await rd.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue; const d = line.slice(5).trim(); if (!d || d === '[DONE]') continue;
        try { const piece = pick(JSON.parse(d)); if (piece) { text += piece; onText && onText(text); } } catch (e) {}
      }
    }
    return text;
  }

  const PROVIDERS = {
    off: { label: 'AI 쓰지 않기', fields: [], stream: async () => { throw Object.assign(new Error('AI가 꺼져 있어요'), { code: 'off' }); } },
    claude: {
      label: 'Claude (Claude 안에서 열었을 때)', fields: [], auto: true,
      ready: () => !!claudeSample,
      stream: async (prompt, cfg, o) => { if (!claudeSample) throw Object.assign(new Error('Claude 안에서 열었을 때만 쓸 수 있어요'), { code: 'unavailable' }); const r = await claudeSample(prompt, { onText: ({ text }) => o.onText && o.onText(text), signal: o.signal, cache: false }); return r.text; }
    },
    anthropic: {
      label: 'Anthropic API (내 키)', fields: [['key', 'API 키', 'password', 'sk-ant-…'], ['model', '모델', 'text', 'claude-sonnet-5-5']],
      ready: c => !!c.key,
      stream: (prompt, c, o) => fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: o.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': c.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: c.model || 'claude-sonnet-5-5', max_tokens: 4000, stream: true, messages: [{ role: 'user', content: prompt }] })
      }).then(r => sse(r, j => j.type === 'content_block_delta' && j.delta && j.delta.text, o.onText))
    },
    openai: {
      label: 'OpenAI 호환 API (OpenAI · Gemini · 학교/회사 통합 API 등)', fields: [['base', '주소 (Base URL)', 'text', 'https://api.openai.com/v1'], ['key', 'API 키', 'password', ''], ['model', '모델', 'text', 'gpt-5']],
      ready: c => !!c.key && !!c.model,
      stream: (prompt, c, o) => fetch((c.base || 'https://api.openai.com/v1').replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST', signal: o.signal,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.key },
        body: JSON.stringify({ model: c.model, stream: true, messages: [{ role: 'user', content: prompt }] })
      }).then(r => sse(r, j => j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content, o.onText))
    },
    server: {
      /* 희곡타자기가 직접 AI를 제공할 때 쓸 자리. 서버는 {prompt}를 받아 SSE(data: {"text":"조각"}) 또는 JSON {text}로 답하면 돼요. */
      label: '희곡타자기 AI 서버 (준비 중 · 직접 주소 입력)', fields: [['url', '서버 주소', 'text', 'https://…/ai'], ['key', '이용 토큰', 'password', '']],
      ready: c => !!c.url,
      stream: async (prompt, c, o) => {
        const r = await fetch(c.url, { method: 'POST', signal: o.signal, headers: Object.assign({ 'content-type': 'application/json' }, c.key ? { authorization: 'Bearer ' + c.key } : {}), body: JSON.stringify({ prompt, app: 'heegok-typewriter' }) });
        if ((r.headers.get('content-type') || '').includes('event-stream')) return sse(r, j => j.text, o.onText);
        if (!r.ok) throw new Error('HTTP ' + r.status); const j = await r.json(); o.onText && o.onText(j.text || ''); return j.text || '';
      }
    }
  };

  function load() { try { return Object.assign({ provider: 'auto', cfg: {} }, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { return { provider: 'auto', cfg: {} }; } }
  function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} }
  let state = load();

  /* 'auto' = Claude 안이면 Claude, 아니면 꺼짐 */
  function active() {
    const id = state.provider === 'auto' ? (claudeSample ? 'claude' : 'off') : state.provider;
    const p = PROVIDERS[id] || PROVIDERS.off, c = state.cfg[id] || {};
    return { id, p, c, ready: id !== 'off' && (!p.ready || p.ready(c)) };
  }

  window.HGAI = {
    PROVIDERS,
    attachClaude(fn) { claudeSample = fn; },
    get state() { return JSON.parse(JSON.stringify(state)); },
    set(provider, cfg) { state.provider = provider; if (cfg) state.cfg[provider] = cfg; save(state); },
    forget() { state = { provider: 'auto', cfg: {} }; save(state); },
    status() { const a = active(); return { id: a.id, label: a.p.label, ready: a.ready }; },
    async stream(prompt, opts = {}) { const a = active(); if (!a.ready) throw Object.assign(new Error('AI가 연결되지 않았어요'), { code: 'not_connected' }); return a.p.stream(prompt, a.c, opts); }
  };
})();
