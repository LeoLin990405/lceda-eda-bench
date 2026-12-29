/**
 * Browser-side HTML5 Canvas optical inspection engine for high-resolution DSLR PCB photos.
 * Supports:
 *  - Smooth wheel zoom (0.08x..14x) & drag pan
 *  - Native 1:1 pixel lossless ROI crop straight from 24MP–60MP DSLR images (zero downscale blur)
 *  - Optional CAD/Gerber design reference overlay (Split Curtain + Opacity blend)
 *  - 4-point corner calibration pins (for Homography alignment)
 *  - Interactive VLM component & defect bounding-box overlays
 *  - Interruptible smooth zoom + pulsing reticle focus (`focusBbox`) triggered from reconciled BOM rows
 */
export const VISION_CANVAS_JS = `
(function(global) {
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function prefersReducedMotion() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function createVisionCanvas(canvasEl, callbacks) {
    var ctx = canvasEl.getContext('2d');
    var cb = callbacks || {};
    var state = {
      img: null,
      imgW: 0,
      imgH: 0,
      refImg: null,
      scale: 1,
      tx: 0,
      ty: 0,
      tool: 'pan', // 'pan' | 'roi' | 'corners'
      overlayMode: 'none', // 'none' | 'curtain' | 'blend'
      curtainRatio: 0.5,
      blendAlpha: 0.45,
      dragging: false,
      dragStart: null,
      roiRect: null, // { x, y, w, h } in native image pixels
      corners: [],   // up to 4 points { x, y } in native image pixels
      tileGrid: [],  // planned overlapping high-res DSLR scan tiles
      detections: [], // { label, kind, severity, bboxNorm: [x1,y1,x2,y2] }
      focusHighlight: null, // { bboxNorm, label, startMs, durationMs }
      animRafId: null,
    };

    function cancelAnimation() {
      if (state.animRafId != null) {
        cancelAnimationFrame(state.animRafId);
        state.animRafId = null;
      }
    }

    function resizeCanvas() {
      var rect = canvasEl.getBoundingClientRect();
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var w = Math.max(300, Math.round(rect.width * dpr));
      var h = Math.max(240, Math.round(rect.height * dpr));
      if (canvasEl.width !== w || canvasEl.height !== h) {
        canvasEl.width = w;
        canvasEl.height = h;
      }
      render();
    }

    function fitToView() {
      cancelAnimation();
      if (!state.img || !state.imgW || !state.imgH) return;
      var cw = canvasEl.width;
      var ch = canvasEl.height;
      var pad = 28;
      var s = Math.min((cw - pad * 2) / state.imgW, (ch - pad * 2) / state.imgH);
      state.scale = clamp(s, 0.05, 8);
      state.tx = (cw - state.imgW * state.scale) / 2;
      state.ty = (ch - state.imgH * state.scale) / 2;
      render();
      notifyHud();
    }

    function zoomOneToOne() {
      cancelAnimation();
      if (!state.img) return;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var cx = canvasEl.width / 2;
      var cy = canvasEl.height / 2;
      var imgCx = (cx - state.tx) / state.scale;
      var imgCy = (cy - state.ty) / state.scale;
      state.scale = dpr;
      state.tx = cx - imgCx * state.scale;
      state.ty = cy - imgCy * state.scale;
      render();
      notifyHud();
    }

    function screenToImage(clientX, clientY) {
      var rect = canvasEl.getBoundingClientRect();
      var dpr = canvasEl.width / Math.max(1, rect.width);
      var sx = (clientX - rect.left) * dpr;
      var sy = (clientY - rect.top) * dpr;
      return {
        sx: sx,
        sy: sy,
        ix: (sx - state.tx) / state.scale,
        iy: (sy - state.ty) / state.scale,
      };
    }

    function notifyHud() {
      if (typeof cb.onHud === 'function') {
        cb.onHud({
          hasImage: !!state.img,
          imgW: state.imgW,
          imgH: state.imgH,
          scale: state.scale,
          tool: state.tool,
          roiRect: state.roiRect,
          cornersCount: state.corners.length,
        });
      }
    }

    function extractRoiDataUrl(maxEdgePx) {
      if (!state.img || !state.roiRect) return null;
      var r = state.roiRect;
      var rx = clamp(Math.round(r.x), 0, state.imgW - 1);
      var ry = clamp(Math.round(r.y), 0, state.imgH - 1);
      var rw = clamp(Math.round(r.w), 16, state.imgW - rx);
      var rh = clamp(Math.round(r.h), 16, state.imgH - ry);
      var cap = maxEdgePx || 1600;
      var ratio = Math.min(1, cap / Math.max(rw, rh));
      var outW = Math.max(16, Math.round(rw * ratio));
      var outH = Math.max(16, Math.round(rh * ratio));
      var off = document.createElement('canvas');
      off.width = outW;
      off.height = outH;
      var octx = off.getContext('2d');
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(state.img, rx, ry, rw, rh, 0, 0, outW, outH);
      return {
        dataUrl: off.toDataURL('image/png'),
        srcW: rw,
        srcH: rh,
        outW: outW,
        outH: outH,
        normBox: [
          Number((rx / state.imgW).toFixed(4)),
          Number((ry / state.imgH).toFixed(4)),
          Number(((rx + rw) / state.imgW).toFixed(4)),
          Number(((ry + rh) / state.imgH).toFixed(4)),
        ],
      };
    }

    function exportReferenceDataUrl() {
      if (!state.refImg) return null;
      var w = state.refImg.naturalWidth || state.refImg.width || 1200;
      var h = state.refImg.naturalHeight || state.refImg.height || 800;
      var ratio = Math.min(1, 1400 / Math.max(w, h));
      var off = document.createElement('canvas');
      off.width = Math.max(32, Math.round(w * ratio));
      off.height = Math.max(32, Math.round(h * ratio));
      var octx = off.getContext('2d');
      octx.fillStyle = '#0d1a12';
      octx.fillRect(0, 0, off.width, off.height);
      octx.drawImage(state.refImg, 0, 0, off.width, off.height);
      return off.toDataURL('image/png');
    }

    function drawCornerBrackets(x, y, w, h, len, color, lineW) {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      // Top-left
      ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
      // Top-right
      ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
      // Bottom-right
      ctx.moveTo(x + w, y + h - len); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - len, y + h);
      // Bottom-left
      ctx.moveTo(x + len, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - len);
      ctx.stroke();
    }

    function render(nowMs) {
      var cw = canvasEl.width;
      var ch = canvasEl.height;
      ctx.clearRect(0, 0, cw, ch);

      if (!state.img) {
        // Calibrated fiducial empty state
        ctx.strokeStyle = 'rgba(39, 184, 130, 0.28)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(24, 24, cw - 48, ch - 48);
        ctx.fillStyle = 'rgba(235, 242, 238, 0.84)';
        ctx.font = '600 15px -apple-system, "PingFang SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('上传或选择一张单反实板照片（如 Pico 2 W / 小宝 NAS RK3566 / RK3568）', cw / 2, ch / 2 - 8);
        ctx.fillStyle = 'rgba(165, 184, 175, 0.72)';
        ctx.font = '12.5px -apple-system, "PingFang SC", sans-serif';
        ctx.fillText('支持滚轮无级缩放、拖拽平移、1:1 高清 ROI 切片精读丝印、设计稿卷帘叠图', cw / 2, ch / 2 + 18);
        ctx.textAlign = 'left';
        return;
      }

      ctx.save();
      ctx.translate(state.tx, state.ty);
      ctx.scale(state.scale, state.scale);
      ctx.drawImage(state.img, 0, 0, state.imgW, state.imgH);

      // Optional CAD / Gerber reference overlay
      if (state.refImg && state.overlayMode !== 'none') {
        ctx.save();
        if (state.overlayMode === 'curtain') {
          var splitX = state.imgW * state.curtainRatio;
          ctx.beginPath();
          ctx.rect(splitX, 0, state.imgW - splitX, state.imgH);
          ctx.clip();
          ctx.drawImage(state.refImg, 0, 0, state.imgW, state.imgH);
          ctx.restore();
          ctx.save();
          ctx.strokeStyle = '#E89B48';
          ctx.lineWidth = Math.max(2 / state.scale, 1.5);
          ctx.beginPath();
          ctx.moveTo(splitX, 0);
          ctx.lineTo(splitX, state.imgH);
          ctx.stroke();
          ctx.restore();
        } else if (state.overlayMode === 'blend') {
          ctx.globalAlpha = state.blendAlpha;
          ctx.drawImage(state.refImg, 0, 0, state.imgW, state.imgH);
          ctx.restore();
        }
      }

      // Planned auto-tile scan grid overlay
      for (var t = 0; t < state.tileGrid.length; t++) {
        var tl = state.tileGrid[t];
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
        ctx.lineWidth = Math.max(1.5 / state.scale, 1);
        ctx.setLineDash([6 / state.scale, 4 / state.scale]);
        ctx.strokeRect(tl.x, tl.y, tl.width, tl.height);
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(14, 116, 144, 0.86)';
        var tf = Math.max(11 / state.scale, 10);
        ctx.font = '700 ' + tf + 'px ui-monospace, monospace';
        ctx.fillRect(tl.x + 2 / state.scale, tl.y + 2 / state.scale, 38 / state.scale, tf + 5 / state.scale);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(tl.id, tl.x + 5 / state.scale, tl.y + tf + 2 / state.scale);
      }

      // VLM detections & suspected defects overlay
      for (var i = 0; i < state.detections.length; i++) {
        var d = state.detections[i];
        if (!d.bboxNorm || d.bboxNorm.length !== 4) continue;
        var x1 = d.bboxNorm[0] * state.imgW;
        var y1 = d.bboxNorm[1] * state.imgH;
        var bw = (d.bboxNorm[2] - d.bboxNorm[0]) * state.imgW;
        var bh = (d.bboxNorm[3] - d.bboxNorm[1]) * state.imgH;
        var isDefect = d.kind === 'defect';
        var col = isDefect ? '#F87171' : '#27B882';
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(2 / state.scale, 1.2);
        ctx.strokeRect(x1, y1, bw, bh);
        var fontPx = Math.max(11 / state.scale, 10);
        ctx.font = '700 ' + fontPx + 'px ui-monospace, Menlo, sans-serif';
        var lbl = d.label || '';
        if (lbl) {
          var tw = ctx.measureText(lbl).width + 8 / state.scale;
          var th = fontPx + 6 / state.scale;
          ctx.fillStyle = isDefect ? 'rgba(180, 35, 24, 0.92)' : 'rgba(11, 94, 66, 0.92)';
          ctx.fillRect(x1, Math.max(0, y1 - th), tw, th);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(lbl, x1 + 4 / state.scale, Math.max(fontPx, y1 - 3 / state.scale));
        }
      }

      // Focused component pulsing reticle (from clicking reconciled BOM row)
      if (state.focusHighlight && state.focusHighlight.bboxNorm) {
        var fh = state.focusHighlight;
        var elapsed = (nowMs != null ? nowMs : performance.now()) - fh.startMs;
        var progress = clamp(elapsed / fh.durationMs, 0, 1);
        var fx1 = fh.bboxNorm[0] * state.imgW;
        var fy1 = fh.bboxNorm[1] * state.imgH;
        var fw = Math.max(8, (fh.bboxNorm[2] - fh.bboxNorm[0]) * state.imgW);
        var fhH = Math.max(8, (fh.bboxNorm[3] - fh.bboxNorm[1]) * state.imgH);
        var pulseWave = prefersReducedMotion() ? 0 : Math.sin(progress * Math.PI * 3);
        var padPx = (6 + Math.abs(pulseWave) * 8) / state.scale;
        var alpha = progress < 0.8 ? 0.95 : Math.max(0.45, 1 - (progress - 0.8) * 2.5);

        ctx.save();
        ctx.fillStyle = 'rgba(232, 155, 72, ' + (0.14 * alpha).toFixed(3) + ')';
        ctx.fillRect(fx1, fy1, fw, fhH);

        // Pulsing outer copper halo
        ctx.strokeStyle = 'rgba(232, 155, 72, ' + (0.85 * alpha).toFixed(3) + ')';
        ctx.lineWidth = Math.max(2.5 / state.scale, 1.5);
        ctx.strokeRect(fx1 - padPx, fy1 - padPx, fw + padPx * 2, fhH + padPx * 2);

        // Crisp precision corner brackets
        var bLen = Math.min(fw, fhH) * 0.28;
        drawCornerBrackets(
          fx1 - 2 / state.scale,
          fy1 - 2 / state.scale,
          fw + 4 / state.scale,
          fhH + 4 / state.scale,
          Math.max(bLen, 10 / state.scale),
          '#34D399',
          Math.max(3 / state.scale, 2),
        );

        if (fh.label) {
          var fPx = Math.max(12 / state.scale, 11);
          ctx.font = '700 ' + fPx + 'px ui-monospace, Menlo, sans-serif';
          var ftw = ctx.measureText(fh.label).width + 12 / state.scale;
          var fth = fPx + 8 / state.scale;
          ctx.fillStyle = '#B85D19';
          ctx.fillRect(fx1, Math.max(0, fy1 - fth - 4 / state.scale), ftw, fth);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(fh.label, fx1 + 6 / state.scale, Math.max(fPx, fy1 - 8 / state.scale));
        }
        ctx.restore();
      }

      // ROI selection rectangle
      if (state.roiRect && state.roiRect.w > 4 && state.roiRect.h > 4) {
        var r = state.roiRect;
        ctx.fillStyle = 'rgba(39, 184, 130, 0.16)';
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeStyle = '#34D399';
        ctx.lineWidth = Math.max(2.2 / state.scale, 1.5);
        ctx.setLineDash([8 / state.scale, 5 / state.scale]);
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.setLineDash([]);
        drawCornerBrackets(r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * 0.18, '#34D399', Math.max(3 / state.scale, 1.8));
      }

      // 4-point perspective calibration corners
      for (var c = 0; c < state.corners.length; c++) {
        var pt = state.corners[c];
        var rad = 7 / state.scale;
        ctx.fillStyle = '#E89B48';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0B100E';
        ctx.lineWidth = 1.5 / state.scale;
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 ' + (12 / state.scale) + 'px ui-monospace, monospace';
        ctx.fillText('P' + (c + 1), pt.x + rad + 3 / state.scale, pt.y + 4 / state.scale);
      }

      ctx.restore();
    }

    function focusBbox(bboxNorm, label) {
      if (!state.img || !Array.isArray(bboxNorm) || bboxNorm.length !== 4) return false;
      cancelAnimation();
      var x1 = clamp(bboxNorm[0], 0, 1) * state.imgW;
      var y1 = clamp(bboxNorm[1], 0, 1) * state.imgH;
      var x2 = clamp(bboxNorm[2], 0, 1) * state.imgW;
      var y2 = clamp(bboxNorm[3], 0, 1) * state.imgH;
      var bw = Math.max(16, x2 - x1);
      var bh = Math.max(16, y2 - y1);
      var cxImg = x1 + bw / 2;
      var cyImg = y1 + bh / 2;

      var cw = canvasEl.width;
      var ch = canvasEl.height;
      // Frame the component with ~2.6x surrounding PCB context
      var targetScale = clamp(Math.min(cw / (bw * 2.6), ch / (bh * 2.6)), 0.25, 8);
      var targetTx = cw / 2 - cxImg * targetScale;
      var targetTy = ch / 2 - cyImg * targetScale;

      var startScale = state.scale;
      var startTx = state.tx;
      var startTy = state.ty;
      var startMs = performance.now();
      var moveMs = prefersReducedMotion() ? 0 : 280;
      var pulseMs = prefersReducedMotion() ? 600 : 1600;

      state.focusHighlight = {
        bboxNorm: bboxNorm.slice(),
        label: label || '',
        startMs: startMs,
        durationMs: pulseMs,
      };

      if (prefersReducedMotion()) {
        state.scale = targetScale;
        state.tx = targetTx;
        state.ty = targetTy;
        render(startMs);
        notifyHud();
        return true;
      }

      function step(now) {
        var elapsed = now - startMs;
        if (moveMs > 0) {
          var mt = clamp(elapsed / moveMs, 0, 1);
          var e = easeOutCubic(mt);
          state.scale = startScale + (targetScale - startScale) * e;
          state.tx = startTx + (targetTx - startTx) * e;
          state.ty = startTy + (targetTy - startTy) * e;
        }
        render(now);
        if (elapsed < pulseMs) {
          state.animRafId = requestAnimationFrame(step);
        } else {
          state.animRafId = null;
          notifyHud();
        }
      }
      state.animRafId = requestAnimationFrame(step);
      return true;
    }

    canvasEl.addEventListener('wheel', function(e) {
      if (!state.img) return;
      cancelAnimation();
      e.preventDefault();
      var p = screenToImage(e.clientX, e.clientY);
      var factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      var nextScale = clamp(state.scale * factor, 0.08, 14);
      state.tx = p.sx - p.ix * nextScale;
      state.ty = p.sy - p.iy * nextScale;
      state.scale = nextScale;
      render();
      notifyHud();
    }, { passive: false });

    canvasEl.addEventListener('mousedown', function(e) {
      if (!state.img) return;
      cancelAnimation();
      var p = screenToImage(e.clientX, e.clientY);
      if (state.tool === 'corners') {
        if (state.corners.length >= 4) state.corners = [];
        state.corners.push({ x: clamp(p.ix, 0, state.imgW), y: clamp(p.iy, 0, state.imgH) });
        render();
        notifyHud();
        if (typeof cb.onCorners === 'function') cb.onCorners(state.corners.slice());
        return;
      }
      state.dragging = true;
      state.dragStart = p;
      if (state.tool === 'pan') canvasEl.classList.add('dragging');
      if (state.tool === 'roi') {
        state.roiRect = { x: clamp(p.ix, 0, state.imgW), y: clamp(p.iy, 0, state.imgH), w: 0, h: 0 };
      }
    });

    window.addEventListener('mousemove', function(e) {
      if (!state.dragging || !state.dragStart || !state.img) return;
      var p = screenToImage(e.clientX, e.clientY);
      if (state.tool === 'pan') {
        state.tx += p.sx - state.dragStart.sx;
        state.ty += p.sy - state.dragStart.sy;
        state.dragStart = p;
        render();
      } else if (state.tool === 'roi') {
        var x0 = clamp(state.dragStart.ix, 0, state.imgW);
        var y0 = clamp(state.dragStart.iy, 0, state.imgH);
        var x1 = clamp(p.ix, 0, state.imgW);
        var y1 = clamp(p.iy, 0, state.imgH);
        state.roiRect = {
          x: Math.min(x0, x1),
          y: Math.min(y0, y1),
          w: Math.abs(x1 - x0),
          h: Math.abs(y1 - y0),
        };
        render();
      }
    });

    window.addEventListener('mouseup', function() {
      if (!state.dragging) return;
      state.dragging = false;
      canvasEl.classList.remove('dragging');
      if (state.tool === 'roi') {
        if (state.roiRect && (state.roiRect.w < 16 || state.roiRect.h < 16)) {
          state.roiRect = null;
        }
        render();
        notifyHud();
        if (typeof cb.onRoiChange === 'function') {
          cb.onRoiChange(state.roiRect ? extractRoiDataUrl(1600) : null);
        }
      }
    });

    window.addEventListener('resize', resizeCanvas);
    resizeCanvas();

    return {
      loadPhotoUrl: function(url) {
        cancelAnimation();
        return new Promise(function(resolve, reject) {
          var im = new Image();
          im.crossOrigin = 'anonymous';
          im.onload = function() {
            state.img = im;
            state.imgW = im.naturalWidth || im.width;
            state.imgH = im.naturalHeight || im.height;
            state.roiRect = null;
            state.corners = [];
            state.detections = [];
            state.focusHighlight = null;
            resizeCanvas();
            fitToView();
            if (typeof cb.onRoiChange === 'function') cb.onRoiChange(null);
            resolve({ width: state.imgW, height: state.imgH });
          };
          im.onerror = function() { reject(new Error('图片加载失败: ' + url)); };
          im.src = url;
        });
      },
      loadReferenceUrl: function(url) {
        if (!url) {
          state.refImg = null;
          state.overlayMode = 'none';
          render();
          return Promise.resolve();
        }
        return new Promise(function(resolve, reject) {
          var im = new Image();
          im.crossOrigin = 'anonymous';
          im.onload = function() {
            state.refImg = im;
            if (state.overlayMode === 'none') state.overlayMode = 'curtain';
            render();
            resolve();
          };
          im.onerror = function() { reject(new Error('参考图加载失败')); };
          im.src = url;
        });
      },
      setTool: function(t) {
        state.tool = t;
        canvasEl.classList.toggle('roi-mode', t === 'roi' || t === 'corners');
        notifyHud();
      },
      setOverlay: function(mode, value) {
        if (mode) state.overlayMode = mode;
        if (typeof value === 'number') {
          if (state.overlayMode === 'curtain') state.curtainRatio = clamp(value, 0.05, 0.95);
          if (state.overlayMode === 'blend') state.blendAlpha = clamp(value, 0.05, 0.95);
        }
        render();
      },
      clearRoi: function() {
        state.roiRect = null;
        render();
        notifyHud();
        if (typeof cb.onRoiChange === 'function') cb.onRoiChange(null);
      },
      clearCorners: function() {
        state.corners = [];
        render();
        notifyHud();
      },
      setDetections: function(list) {
        state.detections = Array.isArray(list) ? list : [];
        render();
      },
      setTileGrid: function(tiles) {
        state.tileGrid = Array.isArray(tiles) ? tiles : [];
        render();
      },
      focusBbox: focusBbox,
      clearFocus: function() {
        cancelAnimation();
        state.focusHighlight = null;
        render();
      },
      extractAllTileCrops: function(tiles, maxEdgePx) {
        if (!state.img || !Array.isArray(tiles)) return [];
        var cap = maxEdgePx || 1280;
        var out = [];
        for (var i = 0; i < tiles.length; i++) {
          var tl = tiles[i];
          var rx = clamp(Math.round(tl.x), 0, state.imgW - 1);
          var ry = clamp(Math.round(tl.y), 0, state.imgH - 1);
          var rw = clamp(Math.round(tl.width), 16, state.imgW - rx);
          var rh = clamp(Math.round(tl.height), 16, state.imgH - ry);
          var ratio = Math.min(1, cap / Math.max(rw, rh));
          var off = document.createElement('canvas');
          off.width = Math.max(16, Math.round(rw * ratio));
          off.height = Math.max(16, Math.round(rh * ratio));
          var octx = off.getContext('2d');
          octx.imageSmoothingEnabled = true;
          octx.imageSmoothingQuality = 'high';
          octx.drawImage(state.img, rx, ry, rw, rh, 0, 0, off.width, off.height);
          out.push({
            tileId: tl.id,
            normBox: tl.normBox,
            dataUrl: off.toDataURL('image/png'),
          });
        }
        return out;
      },
      fitToView: fitToView,
      zoomOneToOne: zoomOneToOne,
      extractRoiDataUrl: extractRoiDataUrl,
      exportReferenceDataUrl: exportReferenceDataUrl,
      getCorners: function() { return state.corners.slice(); },
      getImageSize: function() { return { width: state.imgW, height: state.imgH }; },
    };
  }

  global.createEdaVisionCanvas = createVisionCanvas;
})(window);
`;
