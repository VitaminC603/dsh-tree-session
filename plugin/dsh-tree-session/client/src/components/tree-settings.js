// src/components/tree-settings.js — 设置区组件。

import { h, useState, useEffect, useCallback } from '../ui.js';
import { sideAskEnv, setDiag } from '../env.js';
import { TreeIcon } from '../icons.js';

    // ===== 设置区组件=====
    // 档位 4 档 slider；领域清单=25 个通用认知领域
    //（通用认知领域清单，zh 标签）；保存写 settings 服务（profile patch 层），
    // 注入面 live 读（settings-section getLiveTreeConfig）——改完下次会话组装即生效，无需重启。
    const DOMAIN_LEVELS = ['入门', '基础', '进阶', '专业'];
    //  旁问思考强度槽位（default=不写跟模型默认档）。
    const EFFORT_SLOTS = ['default', 'off', 'low', 'medium', 'high', 'max'];
    const COGNITIVE_DOMAINS = [
      ['math', '数学'], ['cs', '计算机科学'], ['software', '软件开发'], ['ai', '人工智能'],
      ['physics', '物理学'], ['chemistry', '化学'], ['biology', '生命科学'], ['astronomy', '天文学'],
      ['earth', '地球与环境科学'], ['engineering', '工程技术'], ['health', '医学与健康'], ['psychology', '心理学'],
      ['philosophy', '哲学与宗教'], ['history', '历史学'], ['society', '社会与政治'], ['economics', '经济与金融'],
      ['business', '商业与管理'], ['law', '法学'], ['language', '语言'], ['literature', '文学'],
      ['arts', '艺术'], ['education', '教育与学习'], ['entertainment', '文娱与体育'], ['life', '生活与职场'],
      ['general', '综合'],
    ];
    function TreeSettingsSection(props) {
      const scope = props && props.scope;
      const [snap, setSnap] = useState(null);
      const [bg, setBg] = useState('');
      const [levels, setLevels] = useState({}); // domainId → 1..4（缺键=未设置）
      //  插件全设置面。
      const [effort, setEffort] = useState('default');
      const [mode, setMode] = useState('host');
      const [titleAuto, setTitleAuto] = useState(true);

      const [cProv, setCProv] = useState('');
      const [cModel, setCModel] = useState('');
      //  档位 live 适配：slider 槽位=rpc 读当前模型支持档位（provider reasoningEfforts 映射），
      // 读不到回退固定六槽（EFFORT_SLOTS）。
      const [slots, setSlots] = useState(EFFORT_SLOTS);
      useEffect(() => {
        let stop = false;
        (async () => {
          try {
            const rpc = sideAskEnv.rpc;
            if (typeof rpc !== 'function') return;
            const v = await rpc('sideask-effort-slots', {});
            if (stop || !v || !Array.isArray(v.slots) || !v.slots.length) return;
            setSlots(v.slots);
          } catch { /* 保持默认槽位 */ }
        })();
        return () => { stop = true; };
      }, []);
      const [msg, setMsg] = useState('');
      const [saving, setSaving] = useState(false);
      useEffect(() => {
        if (!scope || typeof scope.subscribe !== 'function') { setSnap(null); return undefined; }
        try { setSnap(scope.getSnapshot()); } catch { /* ignore */ }
        let un = null;
        try { un = scope.subscribe(() => { try { setSnap(scope.getSnapshot()); } catch { /* ignore */ } }); } catch { /* ignore */ }
        return () => { try { un && un(); } catch { /* ignore */ } };
      }, [scope]);
      useEffect(() => {
        if (!snap) return;
        const val = (snap.value && typeof snap.value === 'object') ? snap.value : {};
        setBg(typeof val.userBackground === 'string' ? val.userBackground : '');
        const cl = (val.cognitiveLevels && typeof val.cognitiveLevels === 'object') ? val.cognitiveLevels : {};
        const next = {};
        for (const [id, lv] of Object.entries(cl)) {
          const i = DOMAIN_LEVELS.indexOf(lv);
          if (i >= 0) next[id] = i + 1;
        }
        setLevels(next);
        setEffort(typeof val.sideAskEffort === 'string' && val.sideAskEffort ? val.sideAskEffort : 'default');
        setMode(typeof val.treeAgentMode === 'string' && val.treeAgentMode ? val.treeAgentMode : 'host');
        setTitleAuto(typeof val.cardTitleAuto === 'boolean' ? val.cardTitleAuto : true);

        setCProv(typeof val.consultProvider === 'string' ? val.consultProvider : '');
        setCModel(typeof val.consultModel === 'string' ? val.consultModel : '');
      }, [snap]);
      const save = useCallback(async () => {
        if (saving) return;
        setSaving(true);
        try {
          const cl = {};
          for (const [id, i] of Object.entries(levels)) {
            const name = DOMAIN_LEVELS[Number(i) - 1];
            if (name) cl[id] = name;
          }
          //  保存路=官方 configEditor.edit（rpc tree-settings-save，root 入口 lib/settings-save.js
          // 注册；entry=tree-session 请求时实时解析——嵌套行不可寻址是  三轮修复失败的根因）。
          // editor 校验/序列化写 profile patch/拒上层覆写值；拒绝如实上报点名（configuration.md）。
          const pairs = [
            ['userBackground', bg.trim()],
            ['cognitiveLevels', cl],
            ['sideAskEffort', effort],
            ['treeAgentMode', mode],
            ['cardTitleAuto', titleAuto],
            ['consultProvider', cProv.trim()],
            ['consultModel', cModel.trim()],
          ];
          let res = { ok: false, error: 'rpc 不可用' };
          try {
            const r = sideAskEnv.rpc;
            if (typeof r !== 'function') throw new Error('rpc 不可用');
            res = await r('tree-settings-save', { values: Object.fromEntries(pairs) });
          } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
          setDiag('settings save rpc => ' + JSON.stringify(res));
          setMsg(res && res.ok ? '已保存 ✓ 即时生效（下次会话组装读 live 配置，无需重启）' : `保存被拒：${String((res && res.error) || '')}`);
        } catch (e) { setMsg('保存失败：' + String((e && e.message) || e)); }
        finally { setSaving(false); }
      //  依赖补全：
      // 旧依赖 [bg, levels, saving] 漏掉 effort/mode/titleAuto/cProv/cModel——useCallback
      // 闭包停留在旧渲染，用户拖 slider 选 off 后点保存，payload 仍发旧值 default
      // （profile patch 实证 sideAskEffort: default）→ 旁问不写 reasoningEffort → 模型默认档。
      // React exhaustive-deps 语义：闭包引用的每个 state 都进依赖。
      }, [bg, levels, saving, effort, mode, titleAuto, cProv, cModel]);
      const writable = !snap || snap.writable !== false;
      const inputStyle = { width: '100%', boxSizing: 'border-box', background: 'rgba(127,127,127,0.08)', border: '1px solid rgba(127,127,127,0.25)', borderRadius: 6, color: 'inherit', padding: '6px 8px', fontSize: 13 };
      const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, padding: '2px 0' };
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 760 } },
        // 内容头部树图标
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h(TreeIcon),
          h('span', { style: { fontSize: 14, fontWeight: 600 } }, '想法树'),
        ),
        h('div', { style: { fontSize: 13, opacity: 0.75 } }, '树模式会话的认知画像：决定 agent 可以默认用户已经知道什么（默认值、以对话为准）。未设置的领域不注入、agent 会从直观图景讲起。领域清单=25 个通用认知领域；档位 4 档。保存后即时生效（无需重启）。'),
        !writable ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #e5534b)' } }, '当前连接为只读（设置写入仅限本机回环连接）。') : null,
        h('div', { style: { fontSize: 13, fontWeight: 600 } }, '各知识领域认知水平（slider 拖动=设置；「清除」=该域不记录）'),
        h('div', { style: { maxHeight: 380, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, paddingRight: 6 } },
          COGNITIVE_DOMAINS.map(([id, label]) => {
            const cur = levels[id];
            return h('div', { key: id, style: rowStyle },
              h('span', { style: { width: '9em', flex: '0 0 auto', fontSize: 12 } }, label),
              h('input', {
                type: 'range', min: 1, max: 4, step: 1,
                value: cur || 1,
                disabled: saving,
                onChange: (e) => setLevels(Object.assign({}, levels, { [id]: Number(e.target.value) })),
                style: { flex: '1 1 auto', accentColor: 'currentColor', opacity: cur === undefined ? 0.45 : 1 },
              }),
              h('span', { style: { width: '3.5em', flex: '0 0 auto', fontSize: 12, opacity: cur === undefined ? 0.5 : 0.9 } }, cur ? DOMAIN_LEVELS[cur - 1] : '未设置'),
              h('button', {
                type: 'button', disabled: cur === undefined || saving,
                title: cur === undefined ? '该域当前未设置' : '清除该域记录（回落到不注入）',
                onClick: () => { const n = Object.assign({}, levels); delete n[id]; setLevels(n); },
                style: { fontSize: 11, padding: '2px 6px', cursor: cur === undefined ? 'default' : 'pointer' },
              }, '清除'),
            );
          }),
        ),
        h('div', null,
          h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 4 } }, '背景信息（学历/专业领域等）'),
          h('input', { type: 'text', value: bg, onChange: (e) => setBg(e.target.value), disabled: !writable || saving, placeholder: '例：后端工程师，五年经验', style: inputStyle }),
        ),
        //  旁问与插件设置。
        h('div', { style: { fontSize: 13, fontWeight: 600, marginTop: 6 } }, '旁问与插件设置'),
        h('div', { style: rowStyle },
          h('span', { style: { width: '9em', flex: '0 0 auto', fontSize: 12 } }, '旁问思考强度'),
          h('input', {
            type: 'range', min: 0, max: slots.length - 1, step: 1,
            value: Math.max(0, slots.indexOf(effort)),
            disabled: saving,
            onChange: (e) => setEffort(slots[Number(e.target.value)] || 'default'),
            style: { flex: '1 1 auto', accentColor: 'currentColor' },
          }),
          h('span', { style: { width: '5em', flex: '0 0 auto', fontSize: 12, opacity: 0.9 } }, slots.includes(effort) ? effort : 'default'),
        ),
        h('div', { style: { fontSize: 12, opacity: 0.6 } }, `模型/供应商继承主窗选择；档位列表=当前模型支持档位（${slots.join('/')}）；default=跟模型默认档（主窗强度不继承）。保存后即时生效（旁问子会话物化时写 reasoningEffort，不支持档位 host 侧回退 default）。`),
        h('div', { style: rowStyle },
          h('span', { style: { width: '9em', flex: '0 0 auto', fontSize: 12 } }, '树会话 mode 人设'),
          h('select', { value: mode, disabled: saving, onChange: (e) => setMode(e.target.value), style: Object.assign({}, inputStyle, { width: 'auto' }) },
            ['host', 'analyst', 'concise', 'comprehensive'].map((m) => h('option', { key: m, value: m }, m))),
        ),
        h('div', { style: rowStyle },
          h('span', { style: { width: '9em', flex: '0 0 auto', fontSize: 12 } }, '卡片标题自动生成'),
          h('input', { type: 'checkbox', checked: titleAuto, disabled: saving, onChange: (e) => setTitleAuto(e.target.checked) }),
        ),

        h('div', { style: rowStyle },
          h('span', { style: { width: '9em', flex: '0 0 auto', fontSize: 12 } }, 'analyst 路由'),
          h('input', { type: 'text', value: cProv, onChange: (e) => setCProv(e.target.value), disabled: saving, placeholder: 'provider', style: Object.assign({}, inputStyle, { width: '12em' }) }),
          h('input', { type: 'text', value: cModel, onChange: (e) => setCModel(e.target.value), disabled: saving, placeholder: 'model', style: Object.assign({}, inputStyle, { width: '16em' }) }),
        ),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h('button', { type: 'button', disabled: !writable || saving, onClick: () => void save(), style: Object.assign({}, inputStyle, { width: 'auto', cursor: saving ? 'default' : 'pointer' }) }, saving ? '保存中…' : '保存'),
          msg ? h('span', { style: { fontSize: 12, opacity: 0.8 } }, msg) : null,
        ),
      );
    }
export { TreeSettingsSection };
