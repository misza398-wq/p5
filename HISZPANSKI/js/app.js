(function(){
  "use strict";

  // ---------- KONFIGURACJA ----------
  const STORAGE_KEY = 'hiszpanski_progress_v1';
  const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1'];

  // ---------- ŁĄCZENIE DANYCH (słówka + zwroty) ----------
  // Zakładamy, że w globalnym scope istnieją: window.vocabularyA1, phrasesA1 itd.
  function buildVocabularyDB() {
    const db = { A1: [], A2: [], B1: [], B2: [], C1: [] };
    for (let lvl of LEVELS) {
      const words = window[`vocabulary${lvl}`] || [];
      const phrases = window[`phrases${lvl}`] || [];
      // Dodajemy tylko unikalne (na wszelki wypadek)
      const all = [...words, ...phrases];
      db[lvl] = all;
    }
    return db;
  }

  const VOCAB_DB = buildVocabularyDB();

  // ---------- STRUKTURA DANYCH POSTĘPU ----------
  let progress = {
    // Dla każdego słowa klucz: `${poziom}::${es}`
    items: {},            // { status: 'new'|'learning'|'known', ease: 0..1, reviews: 0, lastReview: null, nextReview: null }
    sessionHistory: [],   // tablica dat (YYYY-MM-DD) dni z nauką
    dailyStats: {},       // dzień -> { learned: 0, time: 0 (minuty) }
    currentLevel: 'A1',
    sessionCount: 0,      // licznik sesji (do powtórek)
    queue: [],            // kolejka słów do pokazania w obecnej sesji
    dontKnowQueue: [],    // słowa oznaczone "nie umiem" w tej sesji (max 10)
    hintWords: [],        // słowa "kojarzę" (do powtórki co 2 sesje)
    knownWordsHistory: [] // historia oznaczeń "umiem" (do odstępów)
  };

  // Zmienne sesji
  let currentWord = null;
  let sessionStartTime = null;
  let learnedTodayCount = 0;
  let touchStartX = 0, touchStartY = 0;

  // ---------- INICJALIZACJA / WCZYTYWANIE ----------
  function loadProgress() {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        progress = { ...progress, ...parsed };
        // Upewnij się, że struktury istnieją
        progress.items = progress.items || {};
        progress.sessionHistory = progress.sessionHistory || [];
        progress.dailyStats = progress.dailyStats || {};
        progress.dontKnowQueue = progress.dontKnowQueue || [];
        progress.hintWords = progress.hintWords || [];
        progress.queue = [];
      } catch(e) { console.warn('Błąd wczytywania', e); }
    }
  }

  function saveProgress() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  }

  // ---------- POMOCNICZE ----------
  function getTodayStr() {
    return new Date().toISOString().slice(0,10);
  }

  function getAllWordsForLevel(level) {
    return VOCAB_DB[level] || [];
  }

  // Klucz słowa
  function getWordKey(level, es) {
    return `${level}::${es}`;
  }

  // Inicjalizuj wpis dla słowa, jeśli nie istnieje
  function ensureItem(word, level) {
    const key = getWordKey(level, word.es);
    if (!progress.items[key]) {
      progress.items[key] = {
        es: word.es,
        pl: word.pl,
        level: level,
        status: 'new',      // new / learning / known
        ease: 0,
        reviews: 0,
        lastReview: null,
        nextReview: null,
        learnedDate: null
      };
    }
    return progress.items[key];
  }

  // ---------- BUDOWANIE KOLEJKI NA SESJĘ ----------
  function buildQueue() {
    const level = progress.currentLevel;
    const allWords = getAllWordsForLevel(level);
    if (!allWords.length) {
      // Jeśli brak słów na tym poziomie, przejdź do następnego (jeśli jest)
      const nextIdx = LEVELS.indexOf(level) + 1;
      if (nextIdx < LEVELS.length) {
        progress.currentLevel = LEVELS[nextIdx];
        return buildQueue();
      }
      return [];
    }

    // Inicjalizuj wpisy dla wszystkich słów
    allWords.forEach(w => ensureItem(w, level));

    const queue = [];
    const now = new Date();
    const today = getTodayStr();

    // 1. Priorytet: słowa z dontKnowQueue (do 10)
    const dontKnowItems = progress.dontKnowQueue
      .map(key => progress.items[key])
      .filter(item => item && item.level === level);
    queue.push(...dontKnowItems.map(i => i.es));
    progress.dontKnowQueue = []; // czyścimy po dodaniu

    // 2. Słowa "kojarzę" – co 2 sesje
    if (progress.sessionCount % 2 === 0) {
      const hintKeys = progress.hintWords.filter(key => {
        const item = progress.items[key];
        return item && item.level === level;
      });
      const hintEs = hintKeys.map(key => progress.items[key].es);
      queue.push(...hintEs);
    }

    // 3. Nowe słowa (status 'new')
    const newWords = allWords.filter(w => {
      const key = getWordKey(level, w.es);
      const item = progress.items[key];
      return item && item.status === 'new';
    }).map(w => w.es);
    queue.push(...newWords);

    // 4. Słowa do powtórki (status 'learning' lub 'known' z odpowiednim nextReview)
    const reviewWords = allWords.filter(w => {
      const key = getWordKey(level, w.es);
      const item = progress.items[key];
      if (!item) return false;
      if (item.status === 'learning') return true;
      if (item.status === 'known' && item.nextReview) {
        const nextDate = new Date(item.nextReview);
        return nextDate <= now;
      }
      return false;
    }).map(w => w.es);
    queue.push(...reviewWords);

    // Usuń duplikaty zachowując kolejność
    const uniqueQueue = [];
    const seen = new Set();
    for (let es of queue) {
      if (!seen.has(es)) {
        seen.add(es);
        uniqueQueue.push(es);
      }
    }

    // Ogranicz do sensownej liczby (np. 30 słów na sesję)
    return uniqueQueue.slice(0, 30);
  }

  // ---------- NASTĘPNE SŁOWO ----------
  function nextWord() {
    if (progress.queue.length === 0) {
      // Zakończenie sesji
      progress.sessionCount++;
      saveProgress();
      updateUIForNoMoreWords();
      return;
    }

    const es = progress.queue.shift();
    const level = progress.currentLevel;
    const word = VOCAB_DB[level].find(w => w.es === es);
    if (!word) {
      // Jeśli nie znaleziono, pomiń
      nextWord();
      return;
    }

    currentWord = { ...word, level };
    document.getElementById('wordEs').textContent = word.es;
    document.getElementById('wordPl').textContent = word.pl;
    updateProgressText();
  }

  function updateUIForNoMoreWords() {
    document.getElementById('wordEs').textContent = '🎉 Koniec sesji!';
    document.getElementById('wordPl').textContent = 'Wróć później';
    document.getElementById('sessionStats').textContent = `Sesja zakończona • Poziom ${progress.currentLevel}`;
  }

  function updateProgressText() {
    const total = progress.queue.length + (currentWord ? 1 : 0);
    const left = progress.queue.length;
    document.getElementById('progressText').textContent = `📖 ${left} słów przed Tobą`;
    document.getElementById('sessionStats').textContent = `Sesja • Poziom ${progress.currentLevel}`;
  }

  // ---------- OBSŁUGA ODPOWIEDZI ----------
  function handleResponse(type) {
    if (!currentWord) return;

    const key = getWordKey(currentWord.level, currentWord.es);
    const item = progress.items[key];
    if (!item) return;

    const today = getTodayStr();
    const now = new Date();

    // Aktualizuj statystyki dnia
    if (!progress.dailyStats[today]) {
      progress.dailyStats[today] = { learned: 0, time: 0 };
    }

    // Rejestruj dzień w historii (jeśli nie było)
    if (!progress.sessionHistory.includes(today)) {
      progress.sessionHistory.push(today);
    }

    if (type === 'know') {
      // Umiem
      if (item.status === 'new') {
        item.status = 'learning';
        learnedTodayCount++;
        progress.dailyStats[today].learned++;
      }
      item.reviews++;
      item.lastReview = now.toISOString();
      
      // Odstępy: po 1. -> 3 sesje, po 2. -> 5 sesji
      if (item.reviews === 1) {
        item.nextReview = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString();
      } else if (item.reviews >= 2) {
        item.status = 'known';
        item.nextReview = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000).toISOString();
      }
    } else if (type === 'hint') {
      // Kojarzę
      if (!progress.hintWords.includes(key)) {
        progress.hintWords.push(key);
      }
      item.lastReview = now.toISOString();
      // Nie zmieniamy statusu
    } else if (type === 'dontKnow') {
      // Nie umiem
      if (!progress.dontKnowQueue.includes(key)) {
        progress.dontKnowQueue.push(key);
        if (progress.dontKnowQueue.length > 10) progress.dontKnowQueue.shift();
      }
      item.status = 'learning';
      item.lastReview = now.toISOString();
      // Następna powtórka jutro
      item.nextReview = new Date(now.getTime() + 1 * 24 * 60 * 60 * 1000).toISOString();
    }

    saveProgress();
    nextWord();
  }

  // ---------- GESTY (dotyk) ----------
  function handleTouchStart(e) {
    const touch = e.touches[0];
    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
  }

  function handleTouchEnd(e) {
    if (!touchStartX || !touchStartY || !currentWord) return;
    const touch = e.changedTouches[0];
    const diffX = touch.clientX - touchStartX;
    const diffY = touch.clientY - touchStartY;
    const absX = Math.abs(diffX);
    const absY = Math.abs(diffY);

    if (Math.max(absX, absY) < 30) return; // minimalny próg

    if (absX > absY) {
      // poziomo
      if (diffX > 0) handleResponse('dontKnow');   // prawo → nie umiem
      else handleResponse('know');                 // lewo → umiem
    } else {
      // pionowo w dół
      if (diffY > 0) handleResponse('hint');       // dół → kojarzę
    }

    touchStartX = touchStartY = 0;
  }

  // ---------- STATYSTYKI ----------
  function updateStatsScreen() {
    const today = getTodayStr();
    const todayStats = progress.dailyStats[today] || { learned: 0, time: 0 };
    const knownTotal = Object.values(progress.items).filter(i => i.status === 'known').length;
    const streak = calculateStreak();

    document.getElementById('statLearnedToday').textContent = todayStats.learned;
    document.getElementById('statKnownTotal').textContent = knownTotal;
    document.getElementById('statTimeToday').textContent = `${Math.round(todayStats.time || 0)} min`;
    document.getElementById('statStreak').textContent = streak;

    renderCalendar();
    updateSummaries();
  }

  function calculateStreak() {
    const sorted = [...progress.sessionHistory].sort().reverse();
    let streak = 0;
    const today = new Date();
    for (let i=0; i<sorted.length; i++) {
      const date = new Date(sorted[i]);
      const expected = new Date(today);
      expected.setDate(today.getDate() - i);
      if (date.toISOString().slice(0,10) === expected.toISOString().slice(0,10)) streak++;
      else break;
    }
    return streak;
  }

  function renderCalendar() {
    const grid = document.getElementById('calendarGrid');
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth();
    const firstDay = new Date(year, month, 1);
    let startDay = firstDay.getDay() || 7; // pon=1, nd=7
    const daysInMonth = new Date(year, month+1, 0).getDate();

    let html = '';
    for (let i=1; i<startDay; i++) html += '<div class="day-cell"></div>';
    for (let d=1; d<=daysInMonth; d++) {
      const dateStr = `${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      const hasStudied = progress.sessionHistory.includes(dateStr);
      const cls = hasStudied ? 'day-cell studied' : 'day-cell';
      html += `<div class="${cls}">${d}</div>`;
    }
    grid.innerHTML = html;
  }

  function updateSummaries() {
    const today = new Date();
    const weekStart = new Date(today);
    weekStart.setDate(today.getDate() - (today.getDay() || 7) + 1);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

    let weekly = 0, monthly = 0;
    Object.entries(progress.dailyStats).forEach(([date, stat]) => {
      const d = new Date(date);
      if (d >= weekStart) weekly += stat.learned || 0;
      if (d >= monthStart) monthly += stat.learned || 0;
    });

    document.getElementById('weeklySummary').textContent = `${weekly} słów`;
    document.getElementById('monthlySummary').textContent = `${monthly} słów`;
  }

  // ---------- ZARZĄDZANIE EKRANAMI ----------
  function showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById(screenId + 'Screen').classList.add('active');
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.screen === screenId);
    });

    if (screenId === 'stats') {
      updateStatsScreen();
    }
  }

  // ---------- RESET ----------
  function resetProgress() {
    if (confirm('Czy na pewno chcesz usunąć cały postęp? Tej operacji nie można cofnąć.')) {
      localStorage.removeItem(STORAGE_KEY);
      location.reload();
    }
  }

  // ---------- START SESJI ----------
  function startSession() {
    progress.sessionCount = progress.sessionCount || 0;
    progress.queue = buildQueue();
    sessionStartTime = Date.now();
    learnedTodayCount = 0;
    nextWord();
  }

  // ---------- INICJALIZACJA APLIKACJI ----------
  function init() {
    loadProgress();
    
    // Jeśli nie ma jeszcze żadnych danych, zainicjuj domyślnie
    if (Object.keys(progress.items).length === 0) {
      // preinicjalizuj słowa A1
      getAllWordsForLevel('A1').forEach(w => ensureItem(w, 'A1'));
    }

    // Event listenery
    document.getElementById('btnKnow').addEventListener('click', () => handleResponse('know'));
    document.getElementById('btnHint').addEventListener('click', () => handleResponse('hint'));
    document.getElementById('btnDontKnow').addEventListener('click', () => handleResponse('dontKnow'));

    const card = document.getElementById('flashcard');
    card.addEventListener('touchstart', handleTouchStart, {passive: true});
    card.addEventListener('touchend', handleTouchEnd);

    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.addEventListener('click', () => showScreen(btn.dataset.screen));
    });

    document.getElementById('resetProgress').addEventListener('click', resetProgress);

    // Start sesji
    startSession();
  }

  init();
})();