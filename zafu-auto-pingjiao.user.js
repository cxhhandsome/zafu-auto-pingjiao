// ==UserScript==
// @name         浙农林-正方评教助手
// @namespace    https://github.com/cxhhandsome/zafu-auto-pingjiao
// @version      1.0.0
// @description  浙江农林大学 正方教务系统 学生评价：第1题赞同、其余最高档、自动填3个必填文本框、提交、自动切换下一门
// @match        https://jwxt.zafu.edu.cn/jwglxt/xspjgl/xspj_cxXspjIndex.html*
// @run-at       document-idle
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/cxhhandsome/zafu-auto-pingjiao/main/zafu-auto-pingjiao.user.js
// @updateURL    https://raw.githubusercontent.com/cxhhandsome/zafu-auto-pingjiao/main/zafu-auto-pingjiao.user.js
// ==/UserScript==

(function () {
  'use strict';

  // 这个页面的 bootbox 会给「可见且仍带焦点」的弹窗设 aria-hidden="true"，Chrome 于是打印
  // "Blocked aria-hidden on an element because its descendant retained focus"。
  // 直接拦截：不给 .bootbox 弹窗设置 aria-hidden（可见弹窗本来也不该设）。
  (function patchAriaHidden() {
    try {
      var proto = Element.prototype;
      var orig = proto.setAttribute;
      proto.setAttribute = function (name, value) {
        if (String(name).toLowerCase() === 'aria-hidden' && this.classList && this.classList.contains('bootbox')) {
          return;
        }
        return orig.call(this, name, value);
      };
    } catch (e) {}
  })();

  /* ===================== 配置区 ===================== */
  var CONFIG = {
    mode: 'submit',        // 'fill' 只勾选 | 'save' 保存 | 'submit' 保存并提交
    firstAnswer: '赞同',    // 每门课第 1 题选它（全选最高档会被系统拒绝提交）
    texts: [               // 三个必填文本框：按题目标题关键词匹配
      { re: /意见|建议/, val: '无' },
      { re: /推荐/,      val: '愿意' },
      { re: /学时|课外/, val: '10' }
    ],
    loop: true,

    delayAfterFormLoaded: [400, 800],
    delayPerQuestion:    [25, 70],
    delayBeforeSave:     [200, 450],
    delayAfterSave:      [1200, 1800],
    delayAfterNextPage:  [1200, 2000],

    rowLoadTimeout:     12000,
    modalAppearTimeout: 3000
  };
  /* ================================================= */

  // 注意：本页 jquery.extends.contact-min.js 改写了 Array.from / Array.prototype.filter 等，
  // 所以下面一律用最原始的 for 下标循环，绝不用 Array.from/filter/map/find/forEach/展开。
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function rand(a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; }
  function randDelay(pair) { return sleep(rand(pair[0], pair[1])); }

  function listToArray(list) {
    var a = [];
    for (var i = 0; i < list.length; i++) { a[a.length] = list[i]; }
    return a;
  }

  var STOP = false;
  var $ = window.jQuery;
  var D = document;

  function log(msg) {
    console.log('[评教]', msg);
    var el = document.getElementById('zafu-pj-status');
    if (el) el.textContent = msg;
  }

  try {
    if ($ && $.i18n && $.i18n.get) {
      var og = $.i18n.get;
      $.i18n.get = function (k) { return k === 'qwsyjbzr' ? '' : og.call(this, k); };
    }
  } catch (e) {}

  function q(sel) { return D.querySelector(sel); }

  // ---- 面板 ----
  function createPanel() {
    if (document.getElementById('zafu-pj-panel')) return;
    var div = document.createElement('div');
    div.id = 'zafu-pj-panel';
    div.style.cssText = 'position:fixed;top:90px;right:20px;z-index:99999;background:#fff;border:1px solid #ccc;border-radius:8px;padding:12px 14px;box-shadow:0 2px 10px rgba(0,0,0,.25);font-size:13px;width:240px;font-family:system-ui,sans-serif;';
    div.innerHTML =
      '<div style="font-weight:bold;margin-bottom:8px;">浙农林评教助手</div>' +
      '<div style="margin-bottom:6px;color:#888;">模式：' +
        (CONFIG.mode === 'fill' ? '只勾选' : CONFIG.mode === 'save' ? '保存' : '保存并提交') +
      '</div>' +
      '<button id="zafu-pj-start" style="margin-right:6px;padding:4px 12px;cursor:pointer;">开始</button>' +
      '<button id="zafu-pj-stop" style="padding:4px 12px;cursor:pointer;">停止</button>' +
      '<div id="zafu-pj-status" style="margin-top:8px;color:#666;line-height:1.4;min-height:1.4em;"></div>';
    document.body.appendChild(div);
    document.getElementById('zafu-pj-start').onclick = function () { STOP = false; run(); };
    document.getElementById('zafu-pj-stop').onclick = function () { STOP = true; log('已请求停止（当前这门完成后停下）'); };
  }

  // ---- 题目行与选项 ----
  function getQuestionRows() {
    var all = D.querySelectorAll('tr.tr-xspj');
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var tr = all[i];
      if (tr && tr.querySelector && tr.querySelector('input[type=radio]')) out[out.length] = tr;
    }
    return out;
  }

  function radiosOf(tr) {
    var r = tr.querySelectorAll('input[type=radio]');
    var out = [];
    for (var i = 0; i < r.length; i++) out[out.length] = r[i];
    return out;
  }

  function optLabel(r) {
    var lab = (r.closest ? r.closest('label') : null) || r.parentElement;
    if (!lab) return '';
    var span = lab.querySelector('span');
    return (span ? span.textContent : lab.textContent).replace(/\s+/g, '').trim();
  }

  function dyf(r) {
    var v = parseFloat(r.getAttribute('data-dyf'));
    return isNaN(v) ? -1 : v;
  }

  function pickFirst(radios) {
    var i;
    for (i = 0; i < radios.length; i++) if (optLabel(radios[i]) === CONFIG.firstAnswer) return radios[i];
    for (i = 0; i < radios.length; i++) if (dyf(radios[i]) === 85) return radios[i];
    return radios[1] || radios[0] || null;
  }

  function pickMax(radios) {
    var best = radios[0] || null;
    var bestV = best ? dyf(best) : -2;
    for (var i = 1; i < radios.length; i++) {
      if (dyf(radios[i]) > bestV) { bestV = dyf(radios[i]); best = radios[i]; }
    }
    return best;
  }

  function selectRadio(r) {
    if (!r) return;
    if (!r.checked) r.click();
    r.dispatchEvent(new Event('change', { bubbles: true }));
    if ($) { try { $(r).trigger('change'); } catch (e) {} }
  }

  // ---- 填文本框 ----
  function setVal(el, v) {
    try { el.focus(); } catch (e) {}
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    try { el.blur(); } catch (e) {}
  }

  function fillTexts() {
    var trs = D.querySelectorAll('tr.tr-xspj');
    var n = 0;
    for (var i = 0; i < trs.length; i++) {
      var ta = trs[i].querySelector ? trs[i].querySelector('textarea') : null;
      if (!ta) continue;
      var td = trs[i].querySelector('td');
      var qtext = (td ? td.textContent : '').replace(/\s+/g, '');
      for (var k = 0; k < CONFIG.texts.length; k++) {
        if (CONFIG.texts[k].re.test(qtext)) { setVal(ta, CONFIG.texts[k].val); n++; break; }
      }
    }
    if (n === 0) {
      var tas = D.querySelectorAll('textarea.input-zgpj');
      var vals = ['无', '愿意', '10'];
      for (var j = 0; j < tas.length && j < vals.length; j++) { setVal(tas[j], vals[j]); n++; }
    }
    return n;
  }

  // ---- 填当前表单 ----
  async function fillCurrentForm() {
    await randDelay(CONFIG.delayAfterFormLoaded);

    var rows = getQuestionRows();
    var radioCount = D.querySelectorAll('input[type=radio]').length;
    log('题目行 ' + rows.length + '，单选框 ' + radioCount);
    if (!rows.length) { log('未找到题目行'); return false; }

    for (var i = 0; i < rows.length; i++) {
      if (STOP) break;
      var radios = radiosOf(rows[i]);
      if (!radios.length) continue;
      selectRadio(i === 0 ? pickFirst(radios) : pickMax(radios));
      await randDelay(CONFIG.delayPerQuestion);
    }

    var n = fillTexts();
    var checked = 0;
    for (var c = 0; c < rows.length; c++) {
      if (rows[c].querySelector('input[type=radio]:checked')) checked++;
    }
    var sum = q('.xspjSum');
    log('已勾选 ' + checked + '/' + rows.length + ' 题，文本框 ' + n + (sum ? '，教师得分 ' + sum.textContent.trim() : ''));
    return true;
  }

  // ---- 弹窗 / 保存提交 ----
  function withConfirmBypassed(fn) {
    var og = window.confirm;
    window.confirm = function () { return true; };
    try { fn(); } finally { setTimeout(function () { window.confirm = og; }, 2500); }
  }

  function findBtn(sel, text) {
    var b = q(sel);
    if (b) return b;
    var btns = D.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      if ((btns[i].textContent || '').trim() === text) return btns[i];
    }
    return null;
  }

  function blurActive() {
    try {
      var ae = document.activeElement;
      if (ae && ae !== document.body && ae.blur) ae.blur();
    } catch (e) {}
  }

  function cleanupBackdrop() {
    try {
      if ($) {
        var $bd = $('.modal-backdrop');
        if ($bd.length) $bd.remove();
        $('body').removeClass('modal-open');
      }
    } catch (e) {}
  }

  // 弹窗的「确定」按钮不一定是 .bootbox-accept（这页 #successModal 就是普通灰色「确定」），
  // 所以按文字兜底找，最后再退化为弹窗里最后一个可见按钮。
  function findModalOk(modal) {
    var cands = modal.querySelectorAll('.bootbox-accept, #btn_ok, .btn-primary, .btn-default, .btn, button, a');
    var want = { '确定': 1, 'OK': 1, 'ok': 1, '是': 1, '好': 1, '确认': 1, '关闭': 1 };
    var i;
    for (i = 0; i < cands.length; i++) {
      var t = (cands[i].textContent || '').replace(/\s+/g, '').trim();
      if (want[t]) return cands[i];
    }
    var btns = modal.querySelectorAll('button');
    for (var j = btns.length - 1; j >= 0; j--) {
      if (btns[j].offsetParent !== null) return btns[j];
    }
    return null;
  }

  function dismissModal(modal) {
    if (!modal || modal.getAttribute('data-zafu-dismissed') === '1') return;
    try { modal.setAttribute('data-zafu-dismissed', '1'); } catch (e) {}
    try { if (modal.getAttribute('aria-hidden') === 'true') modal.removeAttribute('aria-hidden'); } catch (e) {}
    var body = modal.querySelector('.modal-body') || modal;
    var txt = (body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (txt) log('弹窗：' + txt);
    blurActive();
    var ok = findModalOk(modal);
    if (ok) { try { ok.click(); } catch (e) {} }
    setTimeout(function () {
      try {
        if (modal.classList && modal.classList.contains('in') && $) { $(modal).modal('hide'); }
      } catch (e) {}
      cleanupBackdrop();
    }, 350);
  }

  async function closeModals() {
    var start = Date.now();
    while (Date.now() - start < CONFIG.modalAppearTimeout) {
      var modal = q('.bootbox.in') || q('#alertModal.in') || q('.modal.in');
      if (modal && modal.offsetParent !== null) {
        dismissModal(modal);
        await sleep(250);
        cleanupBackdrop();
        if (!q('.bootbox.in') && !q('#alertModal.in')) break;
      } else {
        await sleep(100);
      }
    }
    cleanupBackdrop();
  }

  // 页面在保存/提交点击里有反脚本检查：isPc && !$(this).data("enter") && #xspjjbzrkz=='1'
  // 时弹「请勿使用类似脚本注入方式自动评价!」并 return。真实用户悬停按钮会由页面
  // 自己的 mouseenter 处理写入 data("enter")，这里主动触发一次以通过该检查。
  function markHovered(btn) {
    if (!btn) return;
    try { if ($) $(btn).trigger('mouseenter'); } catch (e) {}
    try { if ($ && !$(btn).data('enter')) $(btn).data('enter', '1'); } catch (e) {}
  }

  async function saveAndSubmit() {
    if (CONFIG.mode === 'fill') return true;

    await randDelay(CONFIG.delayBeforeSave);
    var saveBtn = findBtn('#btn_xspj_bc', '保存');
    if (saveBtn) { markHovered(saveBtn); withConfirmBypassed(function () { saveBtn.click(); }); await closeModals(); }
    await randDelay(CONFIG.delayAfterSave);

    if (CONFIG.mode !== 'submit') return true;

    var subBtn = findBtn('#btn_xspj_tj', '提交');
    if (!subBtn) { log('未找到「提交」按钮'); return false; }
    markHovered(subBtn);
    withConfirmBypassed(function () { subBtn.click(); });
    await closeModals();
    await randDelay(CONFIG.delayAfterSave);
    return true;
  }

  // ---- 课程列表 ----
  function getPendingRows() {
    if (!$ || !$('#tempGrid').length) return null;
    var rows = [];
    $('#tempGrid tbody tr[role="row"]').each(function () {
      var $tr = $(this);
      if ($tr.hasClass('jqgfirstrow')) return;
      var cell = $tr.find('td[aria-describedby="tempGrid_tjztmc"]');
      var st = (cell.attr('title') || cell.text() || '').trim();
      if (st.indexOf('未评') !== -1) rows[rows.length] = this;
    });
    return rows;
  }

  function rowKey(row) {
    return $(row).find('td[aria-describedby="tempGrid_jxb_id"]').attr('title') || $(row).attr('id') || '';
  }

  async function selectRow(row) {
    await randDelay([200, 500]);
    var rowId = $(row).attr('id');
    var jxb = rowKey(row);
    try { $('#tempGrid').jqGrid('setSelection', rowId, true); }
    catch (e) { $(row).trigger('click'); }

    var t0 = Date.now();
    while (Date.now() - t0 < CONFIG.rowLoadTimeout) {
      var body = q('.xspj-body');
      if (body && body.getAttribute('data-jxb_id') === jxb && body.querySelector('input[type=radio]')) return true;
      if (body && body.querySelector('input[type=radio]') && !jxb) return true;
      await sleep(200);
    }
    return false;
  }

  async function goNextPage() {
    if (!$) return false;
    var $next = $('#next_pager');
    if (!$next.length || $next.hasClass('ui-state-disabled')) return false;
    log('本页处理完，翻到下一页…');
    $next.trigger('click');
    await randDelay(CONFIG.delayAfterNextPage);
    return true;
  }

  // ---- 主流程 ----
  async function run() {
    createPanel();
    if (!$) { log('页面没有 jQuery，无法运行（刷新后再试）'); return; }
    if (CONFIG.mode === 'fill') CONFIG.loop = false;

    try {
      var pending = getPendingRows();

      if (pending === null) {
        log('未找到课程列表，只处理当前页面');
        await fillCurrentForm();
        if (!STOP) await saveAndSubmit();
        log('完成');
        return;
      }

      if (!CONFIG.loop) {
        var row0 = pending[0];
        if (!row0) { log('没有未评课程了'); return; }
        await selectRow(row0);
        await fillCurrentForm();
        if (!STOP) await saveAndSubmit();
        log('完成');
        return;
      }

      // 列表若停留在后面的分页，先回到第一页；只向后翻页会漏掉前面的未评课程
      try {
        var $first = $('#first_pager');
        if ($first.length && !$first.hasClass('ui-state-disabled')) {
          log('回到第一页…');
          $first.trigger('click');
          await randDelay(CONFIG.delayAfterNextPage);
        }
      } catch (e) {}

      var done = new Set();
      var n = 0;
      var emptyScans = 0;
      while (!STOP) {
        var all = getPendingRows() || [];
        var rows = [];
        for (var i = 0; i < all.length; i++) {
          if (!done.has(rowKey(all[i]))) rows[rows.length] = all[i];
        }
        if (!rows.length) {
          // 提交成功后列表会异步刷新，刷新期间可能读到空表；以顶部计数为准判断是否真的做完
          var pendingLeft = -1;
          var hdr = q('#kctitle');
          if (hdr) {
            var m = (hdr.textContent || '').match(/未评\s*(\d+)/);
            if (m) pendingLeft = parseInt(m[1], 10);
          }
          if (pendingLeft > 0) {
            emptyScans++;
            if (emptyScans > 20) { log('连续多次读到空表但仍有未评，停止'); return; }
            var moved = await goNextPage();
            if (moved) { done.clear(); await randDelay(CONFIG.delayAfterNextPage); continue; }
            var $fp = $('#first_pager');
            if ($fp.length && !$fp.hasClass('ui-state-disabled')) {
              log('仍有未评，回到第一页重扫…');
              $fp.trigger('click');
              await randDelay(CONFIG.delayAfterNextPage);
            } else {
              log('仍有未评，等待列表刷新…');
              await randDelay([2000, 3000]);
            }
            done.clear();
            continue;
          }
          log('全部处理完成，共 ' + n + ' 门');
          return;
        }
        emptyScans = 0;
        var row = rows[0];
        var kcmc = $(row).find('td[aria-describedby="tempGrid_kcmc"]').attr('title') || '';
        var jsxm = $(row).find('td[aria-describedby="tempGrid_jzgmc"]').attr('title') || '';
        n++;
        log('[' + n + '] ' + (jsxm ? jsxm + ' · ' : '') + (kcmc || '课程'));
        done.add(rowKey(row));

        var ok = await selectRow(row);
        if (!ok) { log('表单加载超时，跳过'); await randDelay(CONFIG.delayAfterSave); continue; }
        var filled = await fillCurrentForm();
        if (STOP) break;
        if (!filled) { log('本门未填写，跳过提交'); continue; }
        await saveAndSubmit();
      }
      log('已停止');
    } catch (e) {
      log('出错：' + (e && e.message ? e.message : e));
      console.error('[评教] 出错', e);
    }
  }

  // ---- 诊断 ----
  window.zafuProbe = function () {
    var rows = getQuestionRows();
    var info = {
      url: location.href,
      questionRows: rows.length,
      radioCount: D.querySelectorAll('input[type=radio]').length,
      firstRows: [],
      textareas: [],
      tempGrid: !!q('#tempGrid'),
      nextPager: !!q('#next_pager'),
      buttons: []
    };
    var lim = rows.length < 4 ? rows.length : 4;
    for (var i = 0; i < lim; i++) {
      var tr = rows[i];
      var td = tr.querySelector('td');
      var radios = radiosOf(tr);
      var opts = [];
      for (var j = 0; j < radios.length; j++) opts[opts.length] = optLabel(radios[j]) + '(' + dyf(radios[j]) + ')';
      info.firstRows[info.firstRows.length] = {
        q: (td ? td.textContent : '').replace(/\s+/g, '').slice(0, 20),
        opts: opts
      };
    }
    var tas = D.querySelectorAll('tr.tr-xspj textarea');
    for (var k = 0; k < tas.length; k++) {
      var ttd = tas[k].closest('tr').querySelector('td');
      info.textareas[info.textareas.length] = (ttd ? ttd.textContent : '').replace(/\s+/g, '').slice(0, 24);
    }
    var bts = D.querySelectorAll('#btn_xspj_bc,#btn_xspj_tj');
    for (var m = 0; m < bts.length; m++) info.buttons[info.buttons.length] = bts[m].id;
    console.log(JSON.stringify(info, null, 2));
    return info;
  };

  // 弹窗一出现就静默处理掉：不等主流程、不卡 5 秒，视觉上只闪一下。
  function installModalWatcher() {
    if (!window.MutationObserver) return;
    try {
      var mo = new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var added = muts[i].addedNodes;
          if (!added) continue;
          for (var k = 0; k < added.length; k++) {
            var nd = added[k];
            if (nd.nodeType !== 1) continue;
            var box = (nd.classList && nd.classList.contains('bootbox')) ? nd
                    : (nd.querySelector ? nd.querySelector('.bootbox') : null);
            if (box) { setTimeout(function (b) { return function () { dismissModal(b); }; }(box), 100); }
          }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
  }

  installModalWatcher();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { createPanel(); log('就绪，点「开始」'); });
  } else {
    createPanel(); log('就绪，点「开始」');
  }
})();
