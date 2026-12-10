/* crowd-ai.js — adds the AI crowd detection tool (Team Chronicles / YOLOv8 Nano)
   to any dashboard page. Does not touch existing code.
   Usage: put <div id="crowd-ai-mount"></div> where you want it, then
   <script src="../js/crowd-ai.js"></script> (adjust path). */
(function () {
  'use strict';
  var TOOL_URL = 'https://remix-jatayu-resq-ai-1398.ai.studio';

  function build(mount) {
    mount.innerHTML =
      '<section style="background:#fff;border-radius:14px;padding:14px;margin:12px 0;box-shadow:0 1px 6px rgba(0,0,0,.12);font-family:inherit">' +
      '<h2 style="margin:0 0 6px;font-size:18px;color:#0a3d52">Crowd Detection (AI)</h2>' +
      '<p style="margin:0 0 10px;font-size:14px;color:#444">Upload a ghat or drone image to count people and see crowd density.</p>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
      '<button id="crowd-ai-open" style="flex:1;min-width:140px;padding:12px;border:0;border-radius:10px;background:#0a3d52;color:#fff;font-size:15px">Open here</button>' +
      '<a href="' + TOOL_URL + '" target="_blank" rel="noopener" style="flex:1;min-width:140px;padding:12px;border-radius:10px;background:#e8f1f4;color:#0a3d52;text-align:center;text-decoration:none;font-size:15px">Open in new tab</a>' +
      '</div>' +
      '<div id="crowd-ai-frame-wrap" style="display:none;margin-top:12px">' +
      '<iframe id="crowd-ai-frame" title="Crowd detection" allow="camera; fullscreen; clipboard-write" ' +
      'style="width:100%;height:75vh;border:1px solid #ccd;border-radius:10px"></iframe>' +
      '<p id="crowd-ai-msg" style="font-size:13px;color:#a33;margin:6px 0 0"></p>' +
      '</div></section>';

    var btn = mount.querySelector('#crowd-ai-open');
    var wrap = mount.querySelector('#crowd-ai-frame-wrap');
    var frame = mount.querySelector('#crowd-ai-frame');
    var msg = mount.querySelector('#crowd-ai-msg');

    btn.addEventListener('click', function () {
      if (!navigator.onLine) {
        wrap.style.display = 'block';
        msg.textContent = 'No internet: the crowd detection tool needs a connection.';
        return;
      }
      wrap.style.display = 'block';
      msg.textContent = '';
      if (!frame.src) frame.src = TOOL_URL;
      // If the tool refuses to be embedded, the frame stays blank; point to the new-tab button.
      setTimeout(function () {
        msg.textContent = 'If the tool does not appear above, use "Open in new tab".';
      }, 6000);
    });
  }

  function init() {
    var mount = document.getElementById('crowd-ai-mount');
    if (mount) build(mount);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
