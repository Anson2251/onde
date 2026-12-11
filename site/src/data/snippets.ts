export const sqliteSnippet = `<span class="tok-kw">const</span> <span class="tok-punct">{</span> <span class="tok-fn">Database</span> <span class="tok-punct">}</span> <span class="tok-punct">=</span> <span class="tok-fn">require</span><span class="tok-punct">(</span><span class="tok-str">"node:sqlite"</span><span class="tok-punct">)</span><span class="tok-punct">;</span>

<span class="tok-kw">const</span> db <span class="tok-punct">=</span> <span class="tok-kw">new</span> <span class="tok-fn">Database</span><span class="tok-punct">(</span><span class="tok-str">":memory:"</span><span class="tok-punct">)</span><span class="tok-punct">;</span>
db<span class="tok-punct">.</span><span class="tok-fn">exec</span><span class="tok-punct">(</span><span class="tok-str">"CREATE TABLE t(v)"</span><span class="tok-punct">)</span><span class="tok-punct">;</span>
db<span class="tok-punct">.</span><span class="tok-fn">prepare</span><span class="tok-punct">(</span><span class="tok-str">"INSERT INTO t VALUES (?)"</span><span class="tok-punct">)</span><span class="tok-punct">.</span><span class="tok-fn">run</span><span class="tok-punct">(</span><span class="tok-str">"hello"</span><span class="tok-punct">)</span><span class="tok-punct">;</span>
<span class="tok-kw">const</span> row <span class="tok-punct">=</span> db<span class="tok-punct">.</span><span class="tok-fn">prepare</span><span class="tok-punct">(</span><span class="tok-str">"SELECT v FROM t"</span><span class="tok-punct">)</span><span class="tok-punct">.</span><span class="tok-fn">get</span><span class="tok-punct">(</span><span class="tok-punct">)</span><span class="tok-punct">;</span>
console<span class="tok-punct">.</span><span class="tok-fn">log</span><span class="tok-punct">(</span>row<span class="tok-punct">.</span>v<span class="tok-punct">)</span><span class="tok-punct">;</span> <span class="tok-comment">// hello</span>`;

export const permissionSnippet = `<span class="tok-punct">$</span> <span class="tok-fn">onde</span> <span class="tok-str">--permission</span> plugin.js
<span class="tok-kw">Error</span><span class="tok-punct">:</span> fs.read is denied for <span class="tok-str">'/etc/passwd'</span> by <span class="tok-punct">&lt;command line&gt;</span>`;

export const ffiSnippet = `<span class="tok-kw">const</span> <span class="tok-punct">{</span> dlopen<span class="tok-punct">,</span> libcName<span class="tok-punct">,</span> usize <span class="tok-punct">}</span> <span class="tok-punct">=</span>
  <span class="tok-fn">require</span><span class="tok-punct">(</span><span class="tok-str">"onde:ffi"</span><span class="tok-punct">)</span><span class="tok-punct">;</span>

<span class="tok-kw">const</span> lib <span class="tok-punct">=</span> <span class="tok-fn">dlopen</span><span class="tok-punct">(</span>libcName<span class="tok-punct">)</span><span class="tok-punct">;</span>

lib<span class="tok-punct">.</span><span class="tok-fn">call</span><span class="tok-punct">(</span><span class="tok-str">"getpid"</span><span class="tok-punct">)</span><span class="tok-punct">;</span>                  <span class="tok-comment">// i32 by default</span>
lib<span class="tok-punct">.</span><span class="tok-fn">call</span><span class="tok-punct">(</span><span class="tok-str">"strlen"</span><span class="tok-punct">,</span> <span class="tok-punct">[</span><span class="tok-str">"onde"</span><span class="tok-punct">]</span><span class="tok-punct">,</span> usize<span class="tok-punct">)</span><span class="tok-punct">;</span> <span class="tok-comment">// 4n</span>

lib<span class="tok-punct">.</span><span class="tok-fn">close</span><span class="tok-punct">(</span><span class="tok-punct">)</span><span class="tok-punct">;</span>`;
