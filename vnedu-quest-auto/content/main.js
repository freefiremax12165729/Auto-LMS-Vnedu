(() => {
  'use strict';
  if (window.__vqMainInstalled) return;
  window.__vqMainInstalled = true;

  const CH = '__vnedu_quest__';
  const HUGE = 1000000000000000;
  const NORMAL = 100;
  // Backend clamps completion saves to max(old, new); a value just above 100
  // bypasses the clamp for inflated rows and renders as 100.00% in the LMS.
  const RESTORE_PCT = 100.00000000000001;
  const state = {
    running: false,
    stopToken: 0,
    mode: 'complete',
    target: NORMAL,
    opts: { videoSpeed: 1, maxPasses: 3, mode: 'complete', resetPercent: 0.1, filter: '', autoReload: true },
    userId: '',
    lopId: '',
    token: ''
  };

  class SkipError extends Error {
    constructor(message) {
      super(message);
      this.skippable = true;
    }
  }

  // ---------------------------------------------------------------- transport

  function emit(event, payload) {
    window.postMessage({ ch: CH, dir: 'event', event, payload, ts: Date.now() }, '*');
  }

  function log(level, msg) {
    window.postMessage({ ch: CH, dir: 'event', event: 'log', level, msg: String(msg), ts: Date.now() }, '*');
  }

  function authToken() {
    if (state.token) return state.token;
    try {
      const raw = localStorage.getItem('authen');
      const j = raw ? JSON.parse(raw) : null;
      state.token = (j && j.jwtToken) || '';
    } catch (e) {
      state.token = '';
    }
    return state.token;
  }

  function setAuthToken(t) {
    state.token = t || '';
    try {
      const raw = localStorage.getItem('authen');
      const j = raw ? JSON.parse(raw) : {};
      j.jwtToken = state.token;
      localStorage.setItem('authen', JSON.stringify(j));
    } catch (e) {
      /* ignore */
    }
  }

  // Mirrors axios toFormData: nested objects -> data[field], arrays -> field[]
  function appendForm(fd, obj, prefix) {
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      if (value === undefined || value === null) continue;
      const name = prefix ? `${prefix}[${key}]` : key;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === 'object' && !(item instanceof Blob)) {
            appendForm(fd, item, `${name}[]`);
          } else {
            fd.append(`${name}[]`, String(item));
          }
        }
      } else if (typeof value === 'object' && !(value instanceof Blob)) {
        appendForm(fd, value, name);
      } else {
        fd.append(name, String(value));
      }
    }
  }

  async function rawRequest(path, data) {
    const isGet = data === undefined || data === null;
    const headers = {};
    const t = authToken();
    if (t) headers.Authorization = t;
    let body;
    if (!isGet) {
      const fd = new FormData();
      appendForm(fd, data, '');
      body = fd;
    }
    const res = await fetch(path, {
      method: isGet ? 'GET' : 'POST',
      headers,
      body,
      credentials: 'include'
    });
    const text = await res.text();
    if (!text) throw new Error(`HTTP ${res.status}: empty response (${path})`);
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error(`HTTP ${res.status}: non-JSON response (${path})`);
    }
    return json;
  }

  async function refreshToken() {
    const r = await rawRequest('/service/security/refreshToken', null);
    if (r && r.success && r.data) {
      setAuthToken(r.data);
      return r.data;
    }
    throw new Error('refreshToken failed: ' + ((r && (r.msg || r.message)) || 'unknown'));
  }

  async function api(path, data) {
    let r = await rawRequest(path, data);
    if (r && r.type === 'require_login') {
      log('warn', 'Phiên đăng nhập hết hạn — đang làm mới token...');
      await refreshToken();
      r = await rawRequest(path, data);
    }
    return r;
  }

  function errMsg(r) {
    return (r && (r.msg || r.message || r.error)) || 'server rejected';
  }

  function sleep(ms, tok) {
    return new Promise((resolve) => {
      setTimeout(() => resolve(tok === state.stopToken), ms);
    });
  }

  function withTimeout(promise, ms, message) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      })
    ]).finally(() => clearTimeout(timer));
  }

  function momentTime() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    let h = d.getHours();
    const ap = h >= 12 ? 'pm' : 'am';
    h = h % 12 || 12;
    return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}, ${h}:${p(d.getMinutes())}:${p(d.getSeconds())} ${ap}`;
  }

  function extractResult(r) {
    const d = r && r.data;
    const progress = Number(d && (d.progress ?? d.result_percent));
    const completion = Number(d && d.completion_state);
    const viewOnly = !!(d && Number(d.view_only) === 1);
    return {
      progress: Number.isFinite(progress) ? progress : NaN,
      completion: Number.isFinite(completion) ? completion : NaN,
      viewOnly,
      raw: r
    };
  }

  function isDone(res) {
    const target = state.target || NORMAL;
    if (state.mode === 'huge') {
      return Number.isFinite(res.progress) && res.progress >= target;
    }
    return (Number.isFinite(res.progress) && res.progress >= target) || res.completion === 1;
  }

  function assertNotViewOnly(r, label) {
    if (r && r.success && r.data && Number(r.data.view_only) === 1) {
      throw new SkipError(`${label}: học liệu chỉ xem lại (${errMsg(r) || 'đã hết hạn'})`);
    }
    return r;
  }

  function assertSaveOk(r, label) {
    if (!r || !r.success) {
      throw new Error(`${label}: ${errMsg(r)}`);
    }
    assertNotViewOnly(r, label);
    return extractResult(r);
  }

  function decodeBase64Utf8(b64) {
    if (!b64) return '';
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (e) {
      return '';
    }
  }

  // ---------------------------------------------------------------- study data

  async function ensureProfile() {
    if (state.userId) return;
    const r = await api('/service/user/getUserProfile');
    if (r && r.success && r.data) {
      state.userId = String((r.data.user && r.data.user.id) ?? '');
      state.lopId = String((r.data.lopHoc && r.data.lopHoc.id) ?? '');
      const name =
        (r.data.user_profile && r.data.user_profile.full_name) ||
        (r.data.user && r.data.user.user_name) ||
        'unknown';
      log('info', `Đăng nhập: ${name} (userId=${state.userId || '?'})`);
    } else {
      log('warn', `Không lấy được hồ sơ người dùng: ${errMsg(r)}`);
    }
  }

  // ---------------------------------------------------------------- module 3: presentation

  async function completePresentation(ctx, tok) {
    const target = state.target || NORMAL;
    const study = await api('/module/lms/service/lessonPresentation/study', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId,
      lopId: ctx.lopId
    });
    if (!study.success) throw new Error('presentation study: ' + errMsg(study));
    const lesson = (study.data && study.data.lessonPresentation) || {};
    const ext = String(lesson.file_extension || '').toLowerCase();
    const paged = ['ppt', 'pptx', 'doc', 'docx', 'pdf'].includes(ext);

    const save = (percent, page) =>
      api('/module/lms/service/lessonPresentationInteractive/saveUserInteractive', {
        data: {
          lesson_presentation_id: ctx.itemId,
          course_id: ctx.courseId,
          course_module_id: ctx.courseModuleId,
          result_percent: Number(percent),
          check: 1,
          check_page: 1,
          process: Number(page),
          time: momentTime(),
          lopId: ctx.lopId
        }
      });

    if (!paged || target > NORMAL) {
      const r = await save(target, 1);
      return assertSaveOk(r, 'presentation save');
    }

    const currentPage = Math.max(
      1,
      Number(study.data && study.data.currentProcess && study.data.currentProcess.process) || 0,
      Number(study.data && study.data.max_page) || 1
    );
    let r = await save(target, currentPage);
    if (!r || !r.success) throw new Error('presentation save: ' + errMsg(r));
    assertNotViewOnly(r, 'presentation save');
    let res = extractResult(r);
    if (isDone(res)) return res;

    // Server recomputes progress from pages; walk pages until it reports done.
    for (let page = currentPage + 1, i = 0; page <= currentPage + 400 && i < 400; page++, i++) {
      if (tok !== state.stopToken) throw new Error('stopped');
      const pct = Math.min(target, Math.max(1, page));
      r = await save(pct, page);
      if (!r || !r.success) throw new Error('presentation save: ' + errMsg(r));
      assertNotViewOnly(r, 'presentation save');
      res = extractResult(r);
      if (isDone(res)) return res;
      if (i % 10 === 0) await sleep(120, tok);
    }
    throw new Error('presentation did not reach ' + target + '%: ' + JSON.stringify((r && r.data) || r));
  }

  // ---------------------------------------------------------------- module 7: free

  async function completeFree(ctx) {
    const target = state.target || NORMAL;
    const study = await api('/module/lms/service/lessonFree/study', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId
    });
    if (!study.success) throw new Error('free study: ' + errMsg(study));
    const r = await api('/module/lms/service/lessonFreeInteractive/saveUserInteractive', {
      data: {
        lesson_free_id: ctx.itemId,
        course_id: ctx.courseId,
        course_module_id: ctx.courseModuleId,
        result_percent: target
      }
    });
    return assertSaveOk(r, 'free save');
  }

  // ---------------------------------------------------------------- module 21: igiao duc

  async function completeIGiaoDuc(ctx) {
    const target = state.target || NORMAL;
    const study = await api('/module/lmsCourse/service/lessonIGiaoDuc/study', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId
    });
    if (!study.success) throw new Error('igiao duc study: ' + errMsg(study));
    const r = await api('/module/lms/service/lessonIGiaoDucInteractive/saveUserInteractive', {
      data: {
        lesson_igiao_duc_id: ctx.itemId,
        course_id: ctx.courseId,
        course_module_id: ctx.courseModuleId,
        result_percent: target
      }
    });
    return assertSaveOk(r, 'igiao duc save');
  }

  // ---------------------------------------------------------------- module 8: homework

  async function completeHomework(ctx) {
    const target = state.target || NORMAL;
    const study = await api('/module/lms/service/homework/studyV2', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId
    });
    if (!study.success) throw new Error('homework study: ' + errMsg(study));
    const r = await api('/module/lms/service/courseModulesCompletion/save', {
      data: {
        course_id: ctx.courseId,
        course_module_id: ctx.courseModuleId,
        result_percent: target
      }
    });
    return assertSaveOk(r, 'homework completion');
  }

  // ---------------------------------------------------------------- module 12: video embed

  function loadYouTubeApi() {
    if (window.YT && typeof window.YT.Player === 'function') return Promise.resolve(true);
    return new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      const timer = setTimeout(() => resolve(false), 10000);
      window.onYouTubeIframeAPIReady = function () {
        clearTimeout(timer);
        if (typeof prev === 'function') {
          try {
            prev();
          } catch (e) {
            /* ignore */
          }
        }
        resolve(true);
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(s);
      }
    });
  }

  async function youtubeDuration(videoId) {
    if (!videoId) return 0;
    const ok = await loadYouTubeApi();
    if (!ok) return 0;
    return new Promise((resolve) => {
      let done = false;
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;';
      document.body.appendChild(host);
      let player = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          if (player && typeof player.destroy === 'function') player.destroy();
        } catch (e) {
          /* ignore */
        }
        host.remove();
        resolve(value);
      };
      const timer = setTimeout(() => finish(0), 15000);
      try {
        player = new window.YT.Player(host, {
          height: '1',
          width: '1',
          videoId,
          playerVars: { autoplay: 0, controls: 0, disablekb: 1 },
          events: {
            onReady: () => {
              const d = Number(player.getDuration());
              finish(Number.isFinite(d) && d > 0 ? d : 0);
            },
            onError: () => finish(0)
          }
        });
      } catch (e) {
        finish(0);
      }
    });
  }

  async function completeVideoEmbed(ctx) {
    const target = state.target || NORMAL;
    const study = await api('/module/lmsCourse/service/lessonVideoEmbed/study', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId
    });
    if (!study.success) throw new Error('video embed study: ' + errMsg(study));
    const lesson = (study.data && study.data.lessonVideoEmbed) || {};
    const link = String(lesson.link_iframe || '');
    const data = {
      lesson_video_embed_id: ctx.itemId,
      course_id: ctx.courseId,
      course_module_id: ctx.courseModuleId,
      result_percent: target
    };
    if (['phet', 'hanhtrangso', 'hoc10', 'taphuan'].some((s) => link.includes(s))) data.durationVideo = 100;
    if (Number(lesson.type_video) === 1) {
      // YouTube embed: server compares time_suspend against real video duration.
      let duration = Number(lesson.duration || 0);
      if (!duration) duration = await youtubeDuration(String(lesson.video_id || ''));
      if (!duration) throw new Error('không đọc được thời lượng video YouTube (video_id=' + (lesson.video_id || '?') + ')');
      log('info', `Video embed YouTube ${ctx.itemId}: thời lượng ${duration.toFixed(1)}s.`);
      data.durationVideo = duration;
      data.time_suspend = duration;
      data.result_percent = target;
    }
    const r = await api('/module/lms/service/lessonVideoEmbedInteractive/saveUserInteractive', { data });
    return assertSaveOk(r, 'video embed save');
  }

  // ---------------------------------------------------------------- module 23: audio

  async function completeAudio(ctx) {
    const target = state.target || NORMAL;
    const study = await api('/module/lms/service/lessonAudio/study', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId
    });
    if (!study.success) throw new Error('audio study: ' + errMsg(study));
    const r = await api('/module/lms/service/lessonAudioInteractive/saveUserInteractive', {
      data: {
        lesson_audio_id: ctx.itemId,
        student_id: ctx.userId,
        course_id: ctx.courseId,
        course_module_id: ctx.courseModuleId,
        resultPercent: target
      }
    });
    return assertSaveOk(r, 'audio save');
  }

  // ---------------------------------------------------------------- module 24: LTI

  async function completeLti(ctx) {
    const target = state.target || NORMAL;
    const study = await api('/module/lti/service/lti/getStudyData', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId
    });
    if (!study.success) throw new Error('lti study: ' + errMsg(study));
    const sd = (study.data && study.data) || {};
    const progression = (sd.result_percent !== undefined && Number(sd.result_percent) >= target && Number(sd.completion_state) === 1);
    if (progression) return { progress: Number(sd.result_percent), completion: 1, raw: study };
    if (!sd.id || !sd.resource_link_id) throw new Error('lti study missing id/resource_link_id');
    const r = await api('/module/lti/service/lti/saveUserInteractive', {
      data: {
        course_id: ctx.courseId,
        course_module_id: ctx.courseModuleId,
        lti_item_id: sd.id,
        resource_link_id: sd.resource_link_id,
        result_percent: target
      }
    });
    return assertSaveOk(r, 'lti save');
  }

  // ---------------------------------------------------------------- module 5: SCORM

  // Mirrors ThamGiaNhiemVuModule5_V2.processScormData: the player posts a flat
  // dataUserInterActive object plus the full cmi JSON string in suspend_data_full.
  async function completeScorm(ctx) {
    const target = state.target || NORMAL;
    const study = await api('/module/lms/service/lessonScorm/study', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId,
      reset: 0
    });
    if (!study.success) throw new Error('scorm study: ' + errMsg(study));
    const sd = (study.data && study.data) || {};
    if (!sd.scormIdActive) throw new Error('scorm study missing scormIdActive');
    const version = String(sd.scormVersion || (sd.scorm && sd.scorm.version) || '1.2');

    if (target > NORMAL) {
      const val = String(target);
      const suspend = 'progress=' + val + ';trigger=first_part_opened';
      const t = /2004/.test(version) ? 'PT10S' : '00:00:10';
      const full = {
        suspend_data: suspend, launch_data: '', comments: '', comments_from_lms: '',
        core: {
          student_id: '', student_name: '', lesson_location: '', credit: '',
          lesson_status: 'completed', entry: '', lesson_mode: 'normal', exit: 'suspend',
          session_time: t, score: { raw: val, min: '0', max: val }
        },
        objectives: {},
        student_data: { mastery_score: '', max_time_allowed: '', time_limit_action: '' },
        student_preference: { audio: '', language: '', speed: '', text: '' },
        interactions: {}
      };
      const fields = {
        lesson_status: 'completed', credit: '', entry: '', exit: 'suspend', lesson_location: '',
        lesson_mode: 'normal', session_time: t, suspend_data: suspend, total_time: t,
        score_max: val, score_min: '0', score_raw: val, pattern: '', slide_id: '',
        objectives_id: '', result: '', student_response: '', latency: '', time: '', type: '', weighting: '',
        lesson_scorm_id: sd.scormIdActive, course_id: ctx.courseId, course_module_id: ctx.courseModuleId,
        version: version, slide_states: {}, suspend_data_full: JSON.stringify(full)
      };
      const r = await api('/module/lms/service/lessonScormInteractive/saveUserInteractive', { data: fields });
      if (!r.success) throw new Error('scorm save: ' + errMsg(r));
      return assertSaveOk(r, 'scorm save');
    }

    // Resume from any existing cmi state the server sent back (suspendData is base64 JSON).
    let cmi = null;
    const prevRaw = decodeBase64Utf8(sd.suspendData);
    if (prevRaw) {
      try {
        cmi = JSON.parse(prevRaw);
      } catch (e) {
        cmi = null;
      }
    }
    let interact;

    if (version === '2004' || version === 'CAM') {
      cmi = cmi && typeof cmi === 'object' ? cmi : {};
      cmi.completion_status = 'completed';
      cmi.success_status = 'passed';
      cmi.progress_measure = '1';
      cmi.score = { ...(cmi.score || {}), raw: '100', min: '0', max: '100', scaled: '1' };
      cmi.session_time = 'PT0H0M1S';
      cmi.exit = 'normal';
      interact = {
        lesson_scorm_id: sd.scormIdActive,
        course_id: ctx.courseId,
        course_module_id: ctx.courseModuleId,
        version,
        lesson_status: 'completed',
        success_status: 'passed',
        progress_measure: '1',
        score_raw: 100,
        score_max: '100',
        score_min: '0',
        scaled: '1',
        pattern: '00:00:01',
        suspend_data: cmi.suspend_data || '',
        exit: 'normal',
        slide_states: {},
        suspend_data_full: JSON.stringify(cmi)
      };
    } else {
      cmi = cmi && typeof cmi === 'object' ? cmi : {};
      cmi.suspend_data = cmi.suspend_data || '';
      cmi.launch_data = cmi.launch_data || '';
      cmi.comments = cmi.comments || '';
      cmi.comments_from_lms = cmi.comments_from_lms || '';
      cmi.core = {
        student_id: '',
        student_name: '',
        lesson_location: '',
        credit: '',
        entry: '',
        lesson_mode: 'normal',
        exit: '',
        ...(cmi.core || {}),
        lesson_status: 'completed',
        session_time: '00:00:01',
        score: { ...((cmi.core && cmi.core.score) || {}), raw: '100', min: '0', max: '100' }
      };
      cmi.objectives = cmi.objectives || {};
      cmi.student_data = cmi.student_data || { mastery_score: '', max_time_allowed: '', time_limit_action: '' };
      cmi.student_preference = cmi.student_preference || { audio: '', language: '', speed: '', text: '' };
      cmi.interactions = cmi.interactions || {};
      interact = {
        lesson_scorm_id: sd.scormIdActive,
        course_id: ctx.courseId,
        course_module_id: ctx.courseModuleId,
        version,
        lesson_status: 'completed',
        credit: '',
        entry: '',
        exit: '',
        lesson_location: '',
        lesson_mode: 'normal',
        session_time: '00:00:01',
        suspend_data: cmi.suspend_data || '',
        total_time: cmi.core.total_time || '00:00:01',
        score_max: '100',
        score_min: '0',
        score_raw: 100,
        pattern: '',
        slide_id: '',
        objectives_id: '',
        result: '',
        student_response: '',
        latency: '',
        time: '',
        type: '',
        weighting: '',
        slide_states: {},
        suspend_data_full: JSON.stringify(cmi)
      };
    }
    const r = await api('/module/lms/service/lessonScormInteractive/saveUserInteractive', { data: interact });
    if (!r.success) throw new Error('scorm save: ' + errMsg(r));
    return assertSaveOk(r, 'scorm save');
  }

  // ---------------------------------------------------------------- module 19: xAPI

  // Mirrors ThamGiaNhiemVuModule19_V2.processXapiData + js/xapiProcess.js SendResult.
  async function completeXapi(ctx) {
    const target = state.target || NORMAL;
    const study = await api('/module/lms/service/lessonXApi/study', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId,
      reset: 0
    });
    if (!study.success) throw new Error('xapi study: ' + errMsg(study));
    const sd = (study.data && study.data) || {};
    const xapiId = sd.xapiIdActive || sd.xapi_id_active || sd.id;
    if (!xapiId) throw new Error('xapi study missing xapiIdActive');

    const savedState = {
      type: 'xapi',
      rootActivityId: null,
      result: {
        completed: true,
        success: true,
        score: { raw: target, min: 0, max: target, scaled: 1 },
        duration: 'PT0H0M1S',
        totalTime: 'PT0H0M1S',
        location: ''
      },
      states: {}
    };
    const data = {
      lesson_status: 'completed',
      success_status: 'passed',
      credit: '',
      entry: '',
      exit: '',
      lesson_location: '',
      lesson_mode: '',
      session_time: '',
      suspend_data: '',
      total_time: 'PT0H0M1S',
      score_max: target,
      score_min: 0,
      score_raw: target,
      scaled: 1,
      pattern: '',
      slide_id: '',
      objectives_id: '',
      result: '',
      student_response: '',
      latency: '',
      time: '',
      type: '',
      weighting: '',
      slide_states: {},
      lesson_xapi_id: xapiId,
      course_id: ctx.courseId,
      course_module_id: ctx.courseModuleId,
      version: sd.xapiVersion,
      result_percent: target,
      suspend_data_full: JSON.stringify(savedState)
    };
    const r = await api('/module/lms/service/lessonXApiInteractive/saveUserInteractive', { data });
    if (!r.success) throw new Error('xapi save: ' + errMsg(r));
    return assertSaveOk(r, 'xapi save');
  }

  // ---------------------------------------------------------------- module 6: video

  function parseQuestionList(lesson) {
    if (!lesson || !lesson.question) return [];
    try {
      const arr = typeof lesson.question === 'string' ? JSON.parse(lesson.question) : lesson.question;
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  async function answerVideoQuestions(lesson, tok) {
    const qs = parseQuestionList(lesson);
    if (!qs.length) return;
    for (const q of qs) {
      if (tok !== state.stopToken) throw new Error('stopped');
      try {
        const r = await api('/module/questionManagement/service/question/getQuestionById', {
          question_id: q.id
        });
        if (!r.success || !r.data) {
          log('warn', `Câu hỏi video ${q.id}: không tải được (${errMsg(r)})`);
          continue;
        }
        const qd = r.data;
        const type = qd.type_code || qd.typeCode || '';
        const answers = Array.isArray(qd.answers) ? qd.answers : Array.isArray(qd.options) ? qd.options : [];
        let answer = null;
        if (['single_choice', 'true_false', 'multiple_choice'].includes(type)) {
          answer = answers
            .map((a, idx) => (Number(a.u) === 1 ? idx : -1))
            .filter((idx) => idx >= 0);
        } else if (type === 'matching') {
          answer = answers.map((a) => a.u);
        }
        if (!answer) {
          log('warn', `Câu hỏi video ${q.id}: dạng ${type || '?'} không tự trả lời được, bỏ qua.`);
          continue;
        }
        const sub = await api('/module/questionManagement/service/question/submitQuestionVideo', {
          question_id: qd.id || q.id,
          answer
        });
        log(sub.success ? 'ok' : 'warn', `Câu hỏi video ${q.id}: ${sub.success ? 'đã trả lời đúng' : errMsg(sub)}`);
      } catch (e) {
        log('warn', `Câu hỏi video ${q.id}: lỗi ${e.message}`);
      }
    }
  }

  function probeDuration(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(0);
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          el.remove();
        } catch (e) {
          /* ignore */
        }
        resolve(value);
      };
      const el = document.createElement('video');
      el.preload = 'metadata';
      el.muted = true;
      el.style.display = 'none';
      el.addEventListener('loadedmetadata', () => {
        const d = Number(el.duration);
        finish(Number.isFinite(d) && d > 0 ? d : 0);
      });
      el.addEventListener('error', () => finish(0));
      const timer = setTimeout(() => finish(0), 20000);
      el.src = url;
      document.documentElement.appendChild(el);
    });
  }

  async function completeVideo(ctx, tok) {
    const target = state.target || NORMAL;
    const study = await api('/module/lms/service/lessonVideo/study', {
      id: ctx.itemId,
      cid: ctx.courseId,
      cMId: ctx.courseModuleId
    });
    if (!study.success) throw new Error('video study: ' + errMsg(study));
    const lesson = (study.data && study.data.lessonVideo) || {};
    const url = lesson.file_url || lesson.video_url || lesson.link || '';
    let duration = Number(lesson.duration || lesson.video_duration || lesson.durationVideo || lesson.time_video || 0);
    if (!duration && url) duration = await probeDuration(url);
    if (!duration || !Number.isFinite(duration)) {
      duration = 100;
      log('warn', 'Không đọc được thời lượng video — dùng mốc 100 giây để thử.');
    }
    const qs = parseQuestionList(lesson);
    log('info', `Video ${ctx.itemId}: thời lượng ${duration.toFixed(1)}s, ${qs.length} câu hỏi kèm.`);
    await answerVideoQuestions(lesson, tok);

    const send = (timePos, percent) =>
      api('/module/lms/service/lessonVideoInteractive/saveUserInteractive', {
        data: {
          lesson_video_id: ctx.itemId,
          student_id: ctx.userId,
          durationVideo: duration,
          course_id: ctx.courseId,
          course_module_id: ctx.courseModuleId,
          resultPercent: percent,
          time_suspend: timePos
        }
      });

    // First try to settle at the end position. Some servers accept it, some flag a jump.
    let save = await send(duration, target);
    assertNotViewOnly(save, 'video save');
    if (save.success) {
      const res = extractResult(save);
      if (isDone(res)) return res;
    }
    if (target > NORMAL) {
      throw new Error('video chưa đạt ' + target + '%: ' + JSON.stringify((save && save.data) || errMsg(save)));
    }
    let abnormal = save && save.data && Number(save.data.is_abnormal) === 1;
    let anchorPos = 0;
    let anchorTs = Date.now();
    if (abnormal) {
      anchorPos = Number(save.data.last_time_action) || 0;
      log('warn', `Server chặn tua video, tiếp tục phát ở mốc ${anchorPos.toFixed(1)}s (tốc độ ${state.opts.videoSpeed}x)...`);
    } else if (save && save.success) {
      const sq = (save.data && (save.data.time_suspend ?? save.data.timeSuspend)) || study.data?.timeSuspend?.time_suspend;
      if (Number.isFinite(Number(sq))) anchorPos = Number(sq);
    } else {
      log('warn', 'Lưu mốc cuối bị từ chối: ' + errMsg(save) + ' — thử phát tuần tự.');
    }

    const speed = Math.max(0.5, Number(state.opts.videoSpeed) || 1);
    const maxSeconds = duration / speed + 90;
    const startedAt = Date.now();
    let lastReport = 0;
    while (true) {
      if (tok !== state.stopToken) throw new Error('stopped');
      const alive = await sleep(1000, tok);
      if (!alive) throw new Error('stopped');
      const elapsed = (Date.now() - startedAt) / 1000;
      if (elapsed > maxSeconds) break;
      const pos = Math.min(duration, anchorPos + (Date.now() - anchorTs) / 1000 * speed);
      const pct = Math.min(target, (pos / duration) * target);
      save = await send(Number(pos.toFixed(2)), pct.toFixed(2));
      assertNotViewOnly(save, 'video save');
      if (save && save.data && Number(save.data.is_abnormal) === 1) {
        const last = Number(save.data.last_time_action);
        if (Number.isFinite(last)) {
          anchorPos = last;
          anchorTs = Date.now();
        }
        log('warn', `Bị đánh dấu tua bất thường — lùi về ${anchorPos.toFixed(1)}s và phát tiếp.`);
        continue;
      }
      if (save.success) {
        const res = extractResult(save);
        if (res.progress - lastReport >= 25 || res.progress >= target) {
          lastReport = res.progress;
          log('info', `Video tiến độ ${Number.isFinite(res.progress) ? res.progress.toFixed(1) + '%' : pct.toFixed(1) + '%'}`);
        }
        if (isDone(res)) return res;
      }
      if (pos >= duration) break;
    }
    const check = await api('/module/lms/service/lessonVideoInteractive/saveUserInteractive', {
      data: {
        lesson_video_id: ctx.itemId,
        student_id: ctx.userId,
        durationVideo: duration,
        course_id: ctx.courseId,
        course_module_id: ctx.courseModuleId,
        resultPercent: target,
        time_suspend: duration
      }
    });
    assertNotViewOnly(check, 'video save');
    if (check.success && isDone(extractResult(check))) return extractResult(check);
    throw new Error('video chưa đạt ' + target + '%: ' + JSON.stringify((check && check.data) || errMsg(check)));
  }

  // ---------------------------------------------------------------- dispatcher

  function runModule(moduleId, ctx, tok, label) {
    log('info', `Bắt đầu ${label} [module ${moduleId}] item=${ctx.itemId} cMId=${ctx.courseModuleId}`);
    switch (moduleId) {
      case '3':
        return completePresentation(ctx, tok);
      case '7':
        return completeFree(ctx);
      case '21':
        return completeIGiaoDuc(ctx);
      case '8':
        return completeHomework(ctx);
      case '12':
        return completeVideoEmbed(ctx);
      case '23':
        return completeAudio(ctx);
      case '24':
        return completeLti(ctx);
      case '6':
        return completeVideo(ctx, tok);
      case '5':
        return completeScorm(ctx);
      case '19':
        return completeXapi(ctx);
      case '4':
      case '22':
        throw new SkipError('bài kiểm tra (quiz) — cần làm thủ công, có giám sát/websocket/mã hóa đề');
      case '9':
        throw new SkipError('khảo sát (survey) — bỏ qua');
      case '13':
      case '14':
      case '15':
      case '16':
      case '17':
        throw new SkipError('phòng học ảo (virtual classroom) — bỏ qua');
      default:
        throw new SkipError(`loại module ${moduleId} chưa hỗ trợ`);
    }
  }

  async function completeMission(mission, tok) {
    const nhiemVuId = String(mission.course_module_id ?? mission.id ?? '');
    if (!nhiemVuId) throw new Error('mission has no course_module_id');
    const info = await api('/service/study/getNhiemVuStudyInformation', { nhiemVuId });
    if (!info.success || !info.data) throw new Error('study info: ' + errMsg(info));
    const cm = info.data.courseModule || {};
    const hocLieu = info.data.hocLieu || {};
    const moduleId = String(cm.module_id ?? mission.module_id ?? '');
    const ctx = {
      nhiemVuId,
      courseId: String(cm.course_id ?? mission.course_id ?? ''),
      courseModuleId: String(cm.id ?? nhiemVuId),
      // ChiTiet.vue binds item-id to courseModule.instance (lesson instance id), not hocLieu.id
      lessonId: String(hocLieu.id ?? ''),
      itemId: String(cm.instance ?? hocLieu.instance ?? hocLieu.id ?? ''),
      moduleId,
      lopId: String(state.lopId || cm.lop_id || hocLieu.lop_id || ''),
      userId: state.userId
    };
    const title = mission.title || cm.title || hocLieu.title || '';
    if (info.data.isXemLaiHocLieu === true || Number(info.data.isXemLaiHocLieu) === 1) {
      throw new SkipError('học liệu chỉ xem lại (isXemLaiHocLieu) — server sẽ không ghi nhận tiến trình');
    }
    return runModule(moduleId, ctx, tok, `nhiệm vụ ${nhiemVuId} "${title}"`);
  }

  // Học liệu lấy từ /service/course/enjoin: id = instance, course_module_id = cMId.
  async function completeCourseItem(course, h, tok) {
    const itemId = String(h.id ?? '');
    const courseModuleId = String(h.course_module_id ?? '');
    if (!itemId || !courseModuleId) throw new Error('học liệu thiếu id/course_module_id');
    if (h.allowStudy === false) throw new SkipError('chưa đủ điều kiện học (allowStudy=false)');
    const moduleId = String(h.module_id ?? '');
    const ctx = {
      nhiemVuId: courseModuleId,
      courseId: String(course.id),
      courseModuleId,
      lessonId: itemId,
      itemId,
      moduleId,
      lopId: String(state.lopId || ''),
      userId: state.userId
    };
    return runModule(moduleId, ctx, tok, `khóa "${course.name || course.id}" / học liệu "${h.title || itemId}"`);
  }

  function missionDone(m) {
    const cs = m.complete_state || {};
    const mid = String(m.module_id ?? '');
    const pct = Number(cs.result_percent);
    const stateVal = Number(cs.completion_state);
    const target = state.target || NORMAL;
    if (mid === '4' || mid === '22') return false;
    if (state.mode === 'huge') return Number.isFinite(pct) && pct >= target;
    if (Number.isFinite(stateVal) && stateVal === 1 && (state.mode !== 'huge' || pct >= target)) return true;
    return Number.isFinite(pct) && pct >= target;
  }

  // LMS dates are "YYYY-MM-DD HH:mm:ss" in local time.
  function parseLmsDate(s) {
    if (!s) return NaN;
    const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return NaN;
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime();
  }

  function timeWindow(startDate, endDate, now) {
    const end = parseLmsDate(endDate);
    if (Number.isFinite(end) && end < now) return 'expired';
    const start = parseLmsDate(startDate);
    if (Number.isFinite(start) && start > now) return 'not_started';
    return 'active';
  }

  function missionWindow(m, now) {
    return timeWindow(m.start_date, m.end_date, now);
  }

  // ---------------------------------------------------------------- course scan

  function coursePct(c) {
    const n = Number(c && c.completion_percent);
    return Number.isFinite(n) ? n : 0;
  }

  async function fetchCourseScan(threshold) {
    const doneAt = Number.isFinite(Number(threshold)) && Number(threshold) > 0 ? Number(threshold) : NORMAL;
    const res = await api('/service/course/getListCourseStudent', {
      tab: '',
      mon_id: '',
      keyword: '',
      start: 0,
      limit: 200,
      start_date: ''
    });
    if (!res || !res.success) throw new Error('Không lấy được danh sách khóa học: ' + errMsg(res));
    const list = (res.data && res.data.data) || [];
    const now = Date.now();
    const done = [];
    const active = [];
    const expired = [];
    const notStarted = [];
    for (const c of list) {
      if (coursePct(c) >= doneAt) {
        done.push(c);
        continue;
      }
      const win = timeWindow(c.start_date, c.end_date, now);
      if (win === 'expired') expired.push(c);
      else if (win === 'not_started') notStarted.push(c);
      else active.push(c);
    }
    return { list, active, expired, notStarted, done };
  }

  function completionFor(h, completions) {
    if (!completions) return null;
    if (completions[h.id]) return completions[h.id];
    for (const v of Object.values(completions)) {
      if (!v) continue;
      if (String(v.instance) === String(h.id)) return v;
      if (String(v.course_module_id) === String(h.course_module_id)) return v;
    }
    return null;
  }

  function itemProgress(h, completions) {
    const comp = completionFor(h, completions);
    const pctRaw = comp && comp.result_percent != null ? comp.result_percent : h.progress;
    const stateRaw = comp ? comp.completion_state : h.is_completed;
    const pct = Number(pctRaw);
    const st = Number(stateRaw);
    return { pct: Number.isFinite(pct) ? pct : 0, state: Number.isFinite(st) ? st : 0 };
  }

  // Mirrors opening /app/khoa-hoc/<id> -> "Vào học": POST /service/course/enjoin
  // returns courseHoclieus (per section) and completions (keyed by lesson instance id).
  async function completeCourse(course, tok) {
    const target = state.target || NORMAL;
    const courseId = String(course.id || '');
    const courseName = course.name || courseId;
    if (!courseId) throw new Error('khóa học thiếu id');
    const enjoin = await api('/service/course/enjoin', { id: courseId });
    if (!enjoin.success) throw new Error('enjoin: ' + errMsg(enjoin));
    const d = enjoin.data || {};
    if (state.mode !== 'huge' && (d.isXemLai === true || Number(d.isXemLai) === 1)) {
      throw new SkipError('khóa học chỉ xem lại (isXemLai) — server sẽ không ghi nhận tiến trình');
    }
    const completions = d.completions && typeof d.completions === 'object' ? d.completions : {};
    const items = [];
    for (const arr of Object.values(d.courseHoclieus || {})) {
      if (Array.isArray(arr)) items.push(...arr);
    }
    if (!items.length) {
      log('warn', `Khóa "${courseName}" (${courseId}) không có học liệu nào.`);
      return { tried: 0, ok: 0 };
    }
    let tried = 0;
    let ok = 0;
    for (const h of items) {
      if (tok !== state.stopToken) throw new Error('stopped');
      const st = itemProgress(h, completions);
      if (st.pct >= target) continue;
      const id = String(h.id || '');
      const title = h.title || id;
      const moduleId = String(h.module_id ?? '');
      if (!id || !h.course_module_id) {
        log('warn', `Học liệu "${title}" trong khóa "${courseName}" thiếu id/course_module_id — bỏ qua.`);
        continue;
      }
      if (h.allowStudy === false) {
        log('warn', `Học liệu ${id} "${title}" (khóa "${courseName}") chưa mở (allowStudy=false) — bỏ qua.`);
        continue;
      }
      // Học liệu có thể có hạn riêng (detail.end_date) ngắn hơn hạn khóa học;
      // LMS trả view_only và không ghi nhận tiến trình sau mốc này.
      const itemEndRaw = (h.detail && (h.detail.end_date || h.detail.endDate)) || h.end_date;
      const itemEnd = parseLmsDate(itemEndRaw);
      if (Number.isFinite(itemEnd) && itemEnd < Date.now()) {
        log('warn', `Bỏ qua học liệu ${id} "${title}" (khóa "${courseName}"): học liệu đã hết hạn từ ${itemEndRaw}, chỉ xem lại (tiến độ ${st.pct}%).`);
        emit('mission_done', { id, title, module_id: moduleId, ok: false, skipped: true, error: `hết hạn học liệu ${itemEndRaw}` });
        continue;
      }
      emit('mission_start', { id, title, module_id: moduleId });
      tried += 1;
      try {
        const res = await withTimeout(
          completeCourseItem({ id: courseId, name: courseName }, h, tok),
          15 * 60 * 1000,
          'quá thời gian xử lý học liệu'
        );
        const progressText = Number.isFinite(res && res.progress) ? `${res.progress}%` : 'không trả về';
        if (res && (isDone(res) || res.assumeDone)) {
          ok += 1;
          log('ok', `Xong học liệu ${id} "${title}" (khóa "${courseName}") — progress ${progressText}${res.completion === 1 ? ', completion=1' : ''}`);
          emit('mission_done', { id, title, module_id: moduleId, ok: true });
        } else {
          log('warn', `Học liệu ${id} "${title}" (khóa "${courseName}") lưu xong nhưng server chưa xác nhận ${target}% (progress: ${progressText}) — sẽ thử lại lượt sau.`);
          emit('mission_done', { id, title, module_id: moduleId, ok: false, error: `progress: ${progressText}` });
        }
      } catch (e) {
        const message = (e && e.message) || String(e);
        if (message === 'stopped') throw e;
        if (e && e.skippable) {
          log('warn', `Bỏ qua học liệu ${id} "${title}": ${message}`);
          emit('mission_done', { id, title, module_id: moduleId, ok: false, skipped: true, error: message });
        } else {
          log('error', `Lỗi học liệu ${id} "${title}": ${message}`);
          emit('mission_done', { id, title, module_id: moduleId, ok: false, error: message });
        }
      }
      await sleep(500, tok);
    }
    if (tried > 0) log('info', `Khóa "${courseName}": xử lý ${tried} học liệu, xong ${ok}.`);
    return { tried, ok };
  }

  // ---------------------------------------------------------------- reset mode

  // Server ignores result_percent <= 0.1; lowest persisted value is 0.1001,
  // which the course-list endpoint rounds back to "0.1".
  const RESET_MIN_PCT = 0.1001;
  const RESET_MAX_PCT = 99.9;

  function normalizeResetPercent(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0.1) return RESET_MIN_PCT;
    if (n >= 100) return RESET_MAX_PCT;
    const rounded = Math.round(n * 1000000) / 1000000;
    return rounded <= 0.1 ? RESET_MIN_PCT : rounded;
  }

  function resetPercentLabel(p) {
    return p <= RESET_MIN_PCT ? '0.1' : String(p);
  }

  // courseModulesCompletion/save updates each module's result_percent, and the
  // course card's completion_percent is the aggregate of those rows. The
  // endpoint echoes the submitted progress even when the write is rejected,
  // so every reset is verified against enjoin's raw result_percent.
  async function resetCourse(course, percent, tok) {
    const courseId = String(course.id || '');
    const courseName = course.name || courseId;
    if (!courseId) throw new Error('khóa học thiếu id');
    const enjoin = await api('/service/course/enjoin', { id: courseId });
    if (!enjoin.success) throw new Error('enjoin: ' + errMsg(enjoin));
    const d = enjoin.data || {};

    const modules = [];
    const seen = new Set();
    const addModule = (mid, instance, pct) => {
      const id = String(mid ?? '');
      if (!id || seen.has(id)) return;
      seen.add(id);
      modules.push({ id, instance: String(instance ?? ''), pct });
    };
    for (const comp of Object.values(d.completions || {})) {
      if (comp) addModule(comp.course_module_id, comp.instance, comp.result_percent);
    }
    if (!modules.length) {
      for (const arr of Object.values(d.courseHoclieus || {})) {
        if (!Array.isArray(arr)) continue;
        for (const h of arr) addModule(h.course_module_id, h.id, h.progress);
      }
    }
    if (!modules.length) throw new Error('không tìm thấy course_module_id để hạ tiến độ');

    let changed = 0;
    const blocked = [];
    for (const m of modules) {
      if (tok !== state.stopToken) throw new Error('stopped');
      const oldPct = Number(m.pct);
      if (Number.isFinite(oldPct) && oldPct > 100) {
        // Inflated rows (>100%) reject saves <=100% server-side.
        blocked.push({ id: m.id, reason: `tiến độ ${m.pct}% >100%` });
        log('warn', `  module ${m.id}: tiến độ ${m.pct}% >100% — server không cho hạ xuống ${resetPercentLabel(percent)}%`);
        await sleep(150, tok);
        continue;
      }
      const r = await api('/module/lms/service/courseModulesCompletion/save', {
        data: {
          course_id: courseId,
          course_module_id: m.id,
          result_percent: percent
        }
      });
      if (!r || !r.success) throw new Error(`save module ${m.id}: ${errMsg(r)}`);
      if (r.data && Number(r.data.view_only) === 1) {
        blocked.push({ id: m.id, reason: 'view_only' });
        log('warn', `  module ${m.id}: chỉ xem lại (view_only) — bỏ qua`);
        await sleep(150, tok);
        continue;
      }
      changed += 1;
      log('info', `  module ${m.id} (${m.pct ?? '?'}% → ${resetPercentLabel(percent)}%)`);
      await sleep(150, tok);
    }

    // Verify raw enjoin values: rejected writes still return success + echoed progress.
    let remaining = [];
    for (let i = 0; i < 4; i++) {
      const check = await api('/service/course/enjoin', { id: courseId });
      if (check && check.success) {
        const comps = Object.values((check.data || {}).completions || {});
        remaining = [];
        for (const m of modules) {
          const comp = comps.find((c) => String(c.course_module_id) === m.id);
          const p = comp ? Number(comp.result_percent) : NaN;
          if (Number.isFinite(p) && p > percent + 0.000001) {
            remaining.push({ id: m.id, pct: p });
          }
        }
        if (!remaining.length) break;
      }
      await sleep(350, tok);
    }

    if (remaining.length) {
      const reasons = remaining.map((x) => {
        const b = blocked.find((y) => y.id === x.id);
        return b ? `${x.id} (${b.reason})` : `${x.id} (còn ${x.pct}%)`;
      });
      const allBlocked = remaining.every((x) => blocked.some((y) => y.id === x.id));
      const message = allBlocked
        ? `không hạ được: ${reasons.join(', ')}`
        : `server chưa ghi nhận hạ tiến độ: ${reasons.join(', ')}`;
      if (allBlocked) {
        if (changed === 0) throw new SkipError(message);
        log('warn', `Khóa "${courseName}": hạ một phần — ${message}`);
      } else {
        throw new Error(message);
      }
    }

    if (changed === 0) throw new SkipError('không có module nào hạ được');

    // The course-list aggregate can lag behind the module writes; poll briefly.
    let after = null;
    for (let i = 0; i < 6; i++) {
      const scan = await fetchCourseScan();
      after = scan.list.find((x) => String(x.id) === courseId) || null;
      if (after && coursePct(after) < 100) break;
      await sleep(350, tok);
    }
    const afterPct = after ? coursePct(after) : NaN;
    if (blocked.length && remaining.length) {
      // Some modules were lowered, others stay locked/inflated: report partial honestly.
      return { changed, afterPct, blocked };
    }
    if (!Number.isFinite(afterPct) || afterPct >= 100) {
      if (blocked.length) {
        throw new SkipError(`khóa vẫn còn module bị khóa: ${blocked.map((b) => `${b.id} (${b.reason})`).join(', ')}`);
      }
      throw new Error(`server chưa ghi nhận hạ tiến độ (còn ${after ? afterPct : '?'}%)`);
    }
    log('ok', `Đã hạ khóa "${courseName}" (${courseId}) từ ${coursePct(course)}% → ${afterPct}% (${changed} module).`);
    return { changed, afterPct, blocked: [] };
  }

  async function runReset(opts, tok) {
    const percent = normalizeResetPercent(opts.resetPercent);
    const label = resetPercentLabel(percent);
    const filter = String(opts.filter || '').trim().toLowerCase();
    const scan = await fetchCourseScan();
    const now = Date.now();
    const activeDone = scan.list.filter(
      (c) => coursePct(c) >= 100 && timeWindow(c.start_date, c.end_date, now) === 'active'
    );
    const skippedExpired = scan.done.length - activeDone.length;
    let targets = activeDone;
    if (filter) {
      targets = targets.filter((c) => `${c.name || ''} ${c.id || ''}`.toLowerCase().includes(filter));
    }
    emit('missions', { total: targets.length, pending: targets.length, pass: 1 });
    log(
      'info',
      `Chế độ hạ tiến độ: ${targets.length} khóa đang diễn ra ở mức 100%${
        filter ? ` (lọc "${filter}")` : ''
      } → hạ về ${label}%; bỏ qua ${Math.max(0, skippedExpired)} khóa đã hết hạn/chưa mở.`
    );
    let ok = 0;
    let skipped = 0;
    for (const c of targets) {
      if (tok !== state.stopToken) throw new Error('stopped');
      const id = String(c.id || '');
      const title = c.name || id;
      emit('mission_start', { id, title, module_id: 'course' });
      try {
        const r = await withTimeout(resetCourse(c, percent, tok), 2 * 60 * 1000, 'quá thời gian hạ tiến độ khóa');
        if (r.blocked && r.blocked.length) {
          skipped += 1;
          const why = r.blocked.map((b) => `${b.id} (${b.reason})`).join(', ');
          log('warn', `Hạ khóa "${title}" (${id}) một phần (${r.changed} module); còn khóa: ${why}`);
          emit('mission_done', { id, title, module_id: 'course', ok: false, skipped: true, error: why });
        } else {
          ok += 1;
          emit('mission_done', { id, title, module_id: 'course', ok: true });
        }
      } catch (e) {
        const message = (e && e.message) || String(e);
        if (message === 'stopped') throw e;
        if (e && e.skippable) {
          skipped += 1;
          log('warn', `Bỏ qua khóa "${title}" (${id}): ${message}`);
          emit('mission_done', { id, title, module_id: 'course', ok: false, skipped: true, error: message });
        } else {
          log('error', `Lỗi hạ khóa "${title}" (${id}): ${message}`);
          emit('mission_done', { id, title, module_id: 'course', ok: false, error: message });
        }
      }
      await sleep(400, tok);
    }
    log(
      ok === targets.length ? 'ok' : 'warn',
      `Hạ tiến độ xong: ${ok}/${targets.length} khóa về ${label}%${skipped ? `, bỏ qua ${skipped} khóa` : ''}.`
    );
  }

  // ---------------------------------------------------------------- restore mode

  const RESTORE_THRESHOLD = 100.0001;

  function inflatedModules(d) {
    const out = [];
    const seen = new Set();
    const add = (mid, instance, pct, title) => {
      const id = String(mid ?? '');
      const n = Number(pct);
      if (!id || seen.has(id) || !Number.isFinite(n) || n <= RESTORE_THRESHOLD) return;
      seen.add(id);
      out.push({ id, instance: String(instance ?? ''), pct: n, title: title || id });
    };
    for (const comp of Object.values(d.completions || {})) {
      if (comp) add(comp.course_module_id, comp.instance, comp.result_percent, comp.title);
    }
    for (const arr of Object.values(d.courseHoclieus || {})) {
      if (!Array.isArray(arr)) continue;
      for (const h of arr) add(h.course_module_id, h.id, h.progress, h.title);
    }
    return out;
  }

  async function restoreCourse(course, tok) {
    const courseId = String(course.id || '');
    const courseName = course.name || courseId;
    if (!courseId) throw new Error('khóa học thiếu id');
    const enjoin = await api('/service/course/enjoin', { id: courseId });
    if (!enjoin.success) throw new Error('enjoin: ' + errMsg(enjoin));
    const d = enjoin.data || {};
    const modules = inflatedModules(d);
    if (!modules.length) return { changed: 0 };

    emit('mission_start', { id: courseId, title: courseName, module_id: 'course' });
    let changed = 0;
    for (const m of modules) {
      if (tok !== state.stopToken) throw new Error('stopped');
      const r = await api('/module/lms/service/courseModulesCompletion/save', {
        data: {
          course_id: courseId,
          course_module_id: m.id,
          result_percent: RESTORE_PCT
        }
      });
      if (!r || !r.success) throw new Error(`save module ${m.id}: ${errMsg(r)}`);
      if (r.data && Number(r.data.view_only) === 1) {
        throw new Error(`khóa chỉ xem lại (view_only) - server không cho khôi phục module ${m.id}`);
      }
      changed += 1;
      log('info', `  module ${m.id} (${m.pct}% → 100.00%)`);
      await sleep(150, tok);
    }

    const check = await api('/service/course/enjoin', { id: courseId });
    if (!check.success) throw new Error('enjoin kiểm tra: ' + errMsg(check));
    const left = inflatedModules(check.data || {});
    const remaining = left.filter((x) => modules.some((m) => m.id === x.id));
    if (remaining.length) {
      throw new Error('server chưa khôi phục module: ' + remaining.map((m) => `${m.id} (${m.pct}%)`).join(', '));
    }
    log('ok', `Đã khôi phục khóa "${courseName}" (${courseId}) về 100.00% (${changed} module).`);
    return { changed };
  }

  async function runRestore(tok) {
    const scan = await fetchCourseScan();
    const now = Date.now();
    const candidates = scan.list.filter((c) => timeWindow(c.start_date, c.end_date, now) === 'active');
    const skipped = scan.list.length - candidates.length;
    emit('missions', { total: candidates.length, pending: candidates.length, pass: 1 });
    log(
      'info',
      `Chế độ khôi phục 100%: kiểm tra ${candidates.length} khóa đang diễn ra tìm module có tiến độ >100%; bỏ qua ${skipped} khóa đã hết hạn/chưa mở.`
    );
    let ok = 0;
    let repaired = 0;
    for (const c of candidates) {
      if (tok !== state.stopToken) throw new Error('stopped');
      const id = String(c.id || '');
      const title = c.name || id;
      try {
        const r = await withTimeout(restoreCourse(c, tok), 2 * 60 * 1000, 'quá thời gian khôi phục khóa');
        if (r.changed > 0) {
          ok += 1;
          repaired += r.changed;
          emit('mission_done', { id, title, module_id: 'course', ok: true });
        }
      } catch (e) {
        const message = (e && e.message) || String(e);
        if (message === 'stopped') throw e;
        log('error', `Lỗi khôi phục khóa "${title}" (${id}): ${message}`);
        emit('mission_done', { id, title, module_id: 'course', ok: false, error: message });
      }
      await sleep(250, tok);
    }
    log(ok > 0 || repaired > 0 ? 'ok' : 'info', `Khôi phục xong: sửa ${repaired} module trên ${ok}/${candidates.length} khóa.`);
  }

  // ---------------------------------------------------------------- runner

  async function run(opts, tok) {
    const requestedMode = opts.mode === 'reset' || opts.mode === 'restore' || opts.mode === 'huge' ? opts.mode : 'complete';
    state.opts = {
      videoSpeed: Math.max(0.5, Number(opts.videoSpeed) || 1),
      maxPasses: Math.max(1, Number(opts.maxPasses) || 3),
      mode: requestedMode,
      resetPercent: normalizeResetPercent(opts.resetPercent),
      filter: String(opts.filter || ''),
      autoReload: opts.autoReload !== false
    };
    state.mode = requestedMode === 'huge' ? 'huge' : 'complete';
    state.target = requestedMode === 'huge' ? HUGE : NORMAL;
    emit('state', { running: true });
    await ensureProfile();
    if (!authToken()) throw new Error('Không tìm thấy token đăng nhập trong localStorage ("authen"). Hãy đăng nhập LMS trước.');
    if (state.opts.mode === 'reset') {
      await runReset(state.opts, tok);
      return;
    }
    if (state.opts.mode === 'restore') {
      await runRestore(tok);
      return;
    }
    log('info', `Bắt đầu quét nhiệm vụ + khóa học (${state.opts.mode === 'huge' ? '10^15%' : '100%'}, videoSpeed=${state.opts.videoSpeed}x, maxPasses=${state.opts.maxPasses}).`);

    let pass = 0;
    while (tok === state.stopToken) {
      pass += 1;
      if (pass > state.opts.maxPasses) {
        log('info', `Đã chạy đủ ${state.opts.maxPasses} lượt quét.`);
        break;
      }
      let progressed = false;

      // 1) Nhiệm vụ chung (/service/user/getNeededCompleteMission)
      const listRes = await api('/service/user/getNeededCompleteMission', {
        status: '',
        monHocId: '',
        keyword: ''
      });
      if (!listRes || !listRes.success) throw new Error('Không lấy được danh sách nhiệm vụ: ' + errMsg(listRes));
      const all = Array.isArray(listRes.data) ? listRes.data : [];
      const now = Date.now();
      const open = all.filter((m) => !missionDone(m));
      const expired = open.filter((m) => missionWindow(m, now) === 'expired');
      const notStarted = open.filter((m) => missionWindow(m, now) === 'not_started');
      const pending = open.filter((m) => missionWindow(m, now) === 'active');
      log(
        'info',
        `Lượt ${pass}: nhiệm vụ — tổng ${all.length}, ${open.length} chưa xong: ${pending.length} còn hạn, bỏ qua ${expired.length} hết hạn, ${notStarted.length} chưa mở.`
      );
      for (const m of expired) {
        log('warn', `Bỏ qua nhiệm vụ ${m.course_module_id} "${m.title || ''}": đã hết hạn (${m.end_date}).`);
        emit('mission_done', {
          id: String(m.course_module_id ?? m.id ?? ''),
          title: m.title || '',
          module_id: String(m.module_id ?? ''),
          ok: false,
          skipped: true,
          error: 'hết hạn'
        });
      }
      for (const m of notStarted) {
        log('info', `Bỏ qua nhiệm vụ ${m.course_module_id} "${m.title || ''}": chưa đến thời gian mở (${m.start_date}).`);
      }
      if (!open.length) log('ok', 'Tất cả nhiệm vụ chung đã hoàn thành.');
      for (const m of pending) {
        if (tok !== state.stopToken) throw new Error('stopped');
        const id = String(m.course_module_id ?? m.id ?? '');
        const title = m.title || '';
        emit('mission_start', { id, title, module_id: String(m.module_id ?? '') });
        try {
          const res = await withTimeout(completeMission(m, tok), 15 * 60 * 1000, 'quá thời gian xử lý nhiệm vụ');
          const progressText = Number.isFinite(res && res.progress) ? `${res.progress}%` : 'không trả về';
          if (res && (isDone(res) || res.assumeDone)) {
            log('ok', `Xong nhiệm vụ ${id} "${title}" — progress ${progressText}${res.completion === 1 ? ', completion=1' : ''}`);
            emit('mission_done', { id, title, module_id: String(m.module_id ?? ''), ok: true });
          } else {
            log('warn', `Nhiệm vụ ${id} "${title}" lưu xong nhưng server chưa xác nhận ${state.target}% (progress: ${progressText}) — sẽ thử lại lượt sau.`);
            emit('mission_done', { id, title, module_id: String(m.module_id ?? ''), ok: false, error: `progress: ${progressText}` });
          }
          progressed = true;
        } catch (e) {
          const message = (e && e.message) || String(e);
          if (message === 'stopped') throw e;
          if (e && e.skippable) {
            log('warn', `Bỏ qua nhiệm vụ ${id} "${title}": ${message}`);
            emit('mission_done', { id, title, module_id: String(m.module_id ?? ''), ok: false, skipped: true, error: message });
          } else {
            log('error', `Lỗi nhiệm vụ ${id} "${title}": ${message}`);
            emit('mission_done', { id, title, module_id: String(m.module_id ?? ''), ok: false, error: message });
          }
        }
        await sleep(500, tok);
      }

      // 2) Khóa học có tiến độ < target (POST /service/course/getListCourseStudent)
      let scan = null;
      try {
        scan = await fetchCourseScan(state.target);
      } catch (e) {
        log('error', 'Không quét được danh sách khóa học: ' + ((e && e.message) || String(e)));
      }
      if (scan) {
        emit('missions', { total: all.length + scan.list.length, pending: pending.length + scan.active.length, pass });
        log(
          'info',
          `Lượt ${pass}: khóa học — tổng ${scan.list.length}, ${scan.done.length} đã đạt ${state.target}%, ${scan.active.length} chưa đạt còn hạn, bỏ qua ${scan.expired.length} hết hạn, ${scan.notStarted.length} chưa mở.`
        );
        const expiredTargets = state.mode === 'huge' ? scan.expired : [];
        for (const c of scan.expired) {
          if (state.mode === 'huge') {
            log('warn', `Thử khóa đã kết thúc "${c.name || c.id}" (${c.id}): tiến độ ${coursePct(c)}% (chế độ 10^15%).`);
          } else {
            log('warn', `Bỏ qua khóa "${c.name || c.id}" (${c.id}): đã hết hạn (${c.end_date}), tiến độ ${coursePct(c)}%.`);
          }
        }
        for (const c of scan.notStarted) {
          log('info', `Bỏ qua khóa "${c.name || c.id}" (${c.id}): chưa đến thời gian mở (${c.start_date}), tiến độ ${coursePct(c)}%.`);
        }
        for (const c of scan.active.concat(expiredTargets)) {
          if (tok !== state.stopToken) throw new Error('stopped');
          log('info', `Vào khóa "${c.name || c.id}" (${c.id}) — tiến độ ${coursePct(c)}%, hạn ${c.end_date || 'không giới hạn'}.`);
          try {
            const r = await completeCourse(c, tok);
            if (r && r.tried > 0) progressed = true;
          } catch (e) {
            const message = (e && e.message) || String(e);
            if (message === 'stopped') throw e;
            log('warn', `Bỏ qua khóa "${c.name || c.id}" (${c.id}): ${message}`);
          }
          await sleep(500, tok);
        }
      }

      if (!progressed) {
        log('warn', 'Không còn nhiệm vụ/học liệu nào tự xử lý được trong lượt này — dừng (các mục còn lại cần làm thủ công).');
        break;
      }
      await sleep(1000, tok);
    }
  }

  function start(opts) {
    if (state.running) {
      log('warn', 'Đang chạy rồi.');
      return;
    }
    state.stopToken += 1;
    const tok = state.stopToken;
    state.running = true;
    run(opts || {}, tok)
      .catch((e) => {
        const message = (e && e.message) || String(e);
        if (message === 'stopped') log('warn', 'Đã dừng theo yêu cầu.');
        else log('error', 'Dừng do lỗi: ' + message);
      })
      .finally(() => {
        const natural = tok === state.stopToken;
        if (natural) state.running = false;
        emit('state', { running: false });
        if (natural && opts && opts.autoReload !== false) {
          log('info', 'Tự động tải lại trang sau 1 giây...');
          setTimeout(() => location.reload(), 1000);
        }
      });
  }

  function stop() {
    if (!state.running) {
      emit('state', { running: false });
      return;
    }
    state.stopToken += 1;
    state.running = false;
    log('warn', 'Đã yêu cầu dừng.');
    emit('state', { running: false });
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.ch !== CH || d.dir !== 'cmd') return;
    if (d.cmd === 'start') start(d.opts);
    else if (d.cmd === 'stop') stop();
    else if (d.cmd === 'ping') emit('ready', { running: state.running });
  });

  emit('ready', { running: state.running });
})();
