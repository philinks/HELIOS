(() => {
  'use strict';

  const sections = document.querySelectorAll('.guide');
  const languageLinks = document.querySelectorAll('.language-switch a');
  const videos = [...document.querySelectorAll('.guide video')];
  const captions = window.HELIOS_CAPTIONS;

  function updateLanguage() {
    const target = document.getElementById(location.hash.slice(1));
    const english = target?.id === 'en' || target?.closest('.guide')?.lang === 'en';
    const language = english ? 'en' : 'zh-CN';

    document.documentElement.lang = language;
    document.title = english ? 'HELIOS · Offline guide' : 'HELIOS · 离线操作指南';
    for (const link of languageLinks) {
      if (link.lang === language) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
    for (const section of sections) {
      if (section.lang !== language) section.querySelectorAll('video').forEach(video => video.pause());
    }
  }

  function addCaptions(video) {
    const languages = captions?.[video.dataset.clip];
    if (!languages || !window.VTTCue) return;
    for (const [language, cues] of Object.entries(languages)) {
      const track = video.addTextTrack('captions', language === 'en' ? 'English' : '简体中文', language);
      for (const [start, end, text, options] of cues) {
        const cue = new VTTCue(start, end, text);
        if (options.line !== undefined) {
          cue.snapToLines = false;
          cue.line = options.line;
        }
        if (options.position !== undefined) cue.position = options.position;
        if (options.size !== undefined) cue.size = options.size;
        track.addCue(cue);
      }
      track.mode = 'disabled';
    }
  }

  for (const video of videos) {
    addCaptions(video);
    video.addEventListener('play', () => {
      for (const other of videos) if (other !== video) other.pause();
    });
  }
  window.addEventListener('hashchange', updateLanguage);
  updateLanguage();
})();
