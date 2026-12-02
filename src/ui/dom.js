/**
 * DOM 生成ヘルパー (HTML文字列の挿入は行わず、文字列は必ず textContent で設定する)
 */
(function (root) {
  'use strict';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  /**
   * 要素を作成する
   * @param {string} tag
   * @param {Object<string, string|number|boolean|null|undefined>} [attrs]  'text' は textContent, 'class' は className
   * @param {Array<Node|string|null|undefined|false>} [children]
   * @returns {HTMLElement}
   */
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    applyAttrs(node, attrs);
    appendChildren(node, children);
    return node;
  }

  /**
   * SVG 要素を作成する
   * @param {string} tag
   * @param {Object<string, string|number|boolean|null|undefined>} [attrs]
   * @param {Array<Node|string|null|undefined|false>} [children]
   * @returns {SVGElement}
   */
  function svg(tag, attrs, children) {
    const node = document.createElementNS(SVG_NS, tag);
    applyAttrs(node, attrs);
    appendChildren(node, children);
    return node;
  }

  /** @param {Element} node @param {any} attrs */
  function applyAttrs(node, attrs) {
    if (!attrs) return;
    Object.keys(attrs).forEach(function (k) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') node.textContent = String(v);
      else if (k === 'style') throw new Error('style 属性は CSP により使用しません');
      else if (/^on/i.test(k)) throw new Error('インラインイベントハンドラは使用しません');
      else if (/^(href|src|xlink:href|action|formaction|srcdoc|data)$/i.test(k)) throw new Error('外部リソースを参照し得る属性 (' + k + ') は使用しません');
      else node.setAttribute(k === 'className' ? 'class' : k, v === true ? '' : String(v));
    });
  }

  /** @param {Node} node @param {any[]} [children] */
  function appendChildren(node, children) {
    if (!children) return;
    children.forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
  }

  /** 子要素をすべて削除 @param {Node} node */
  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  root.InsulinApp = root.InsulinApp || {};
  root.InsulinApp.dom = Object.freeze({ el, svg, clear, SVG_NS });
})(typeof self !== 'undefined' ? self : this);
