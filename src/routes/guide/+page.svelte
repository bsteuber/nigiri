<script lang="ts">
  import { currentLang, type Lang } from '$lib/i18n.ts';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  let clientLang = $state<Lang | null>(null);
  const lang = $derived<Lang>(clientLang ?? data.lang);
  $effect(() => currentLang.subscribe((v) => (clientLang = v)));
</script>

<svelte:head>
  <title>
    {lang === 'de' ? 'Vorlagen, Wertung & Auslosung — Nigiri' : 'Presets, Scoring & Pairing — Nigiri'}
  </title>
</svelte:head>

<div class="container guide-container">
  <article class="card guide-card">
    {#if lang === 'de'}
      <header class="guide-header">
        <p class="eyebrow">Handbuch</p>
        <h1>Vorlagen, Wertung &amp; Auslosung</h1>
        <p class="lead">
          Wie Nigiris Turniervorlagen genau werten, aussetzen, Vorgaben berechnen und Runden auslosen —
          damit Turnierleitungen und Spielende genau wissen, was zu erwarten ist.
        </p>
        <nav class="toc" aria-label="Inhaltsverzeichnis">
          <a href="#presets">1. Turniervorlagen</a>
          <a href="#scoring">2. Aussetzen, Freilos &amp; Jigo</a>
          <a href="#tiebreakers">3. Feinwertungen</a>
          <a href="#pairing">4. Auslosungsalgorithmus</a>
          <a href="#comparison">5. Vergleich mit OpenGotha &amp; Pairgoth</a>
        </nav>
      </header>

      <section id="presets" class="guide-section">
        <h2>1. Turniervorlagen im Überblick</h2>
        <p>
          Nigiri bietet drei Turniervorlagen mit durchdachten Standardwerten. Alle sichtbaren Parameter
          (Bar, Vorgabe, Bedenkzeit, Tabellenkriterien) lassen sich in den Turniereinstellungen
          anpassen; interne Auslosungsparameter folgen der gewählten Vorlage.
        </p>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Eigenschaft</th>
                <th>EGF Standard <span class="badge badge-blue">Standard</span></th>
                <th>Classic MacMahon</th>
                <th>Deutsches Schweizer System</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Tabellenkriterien</strong></td>
                <td class="mono">MMS → EGFDC → SOS-1 → GoR → Los</td>
                <td class="mono">ScoreX → SOS → SOSOS<br /><span class="muted">(MMS &amp; Siege mit angezeigt)</span></td>
                <td class="mono">NBW → SOSW → SOSOSW</td>
              </tr>
              <tr>
                <td><strong>Auslosungs-Sortierung</strong></td>
                <td class="mono">MMS → SOS → GoR</td>
                <td class="mono">MMS → SOS → SOSOS</td>
                <td class="mono">R1–2: NBW → Setzplatz/GoR<br />R3+: NBW → SOSW → SOSOSW → Setzplatz/GoR</td>
              </tr>
              <tr>
                <td><strong>Aussetzen (pro Runde)</strong></td>
                <td>+0,5 MMS, Gesamtsumme <strong>abgerundet</strong> (1× = +0, 2× = +1)</td>
                <td>+0 ScoreX (Tabelle), <strong>+0,5 MMS</strong> (SOS &amp; Auslosung, nicht abgerundet)</td>
                <td>+0 Punkte</td>
              </tr>
              <tr>
                <td><strong>Punktegruppen beim Losen</strong></td>
                <td>Ganzzahlige Gruppen (<code class="mono">floor</code>)</td>
                <td>Ganzzahlige Gruppen (<code class="mono">floor(29,5) = 29</code>, keine halben Gruppen)</td>
                <td>Halbpunkt-Gruppen (Jigo-Spieler bleiben in eigener 0,5-Gruppe)</td>
              </tr>
              <tr>
                <td><strong>Auto-Top-Bar</strong></td>
                <td>An (ganze Spielstärke, friert ab Runde 1 ein)</td>
                <td>An (ganze Spielstärke, friert ab Runde 1 ein)</td>
                <td>Aus (alle starten bei 0)</td>
              </tr>
              <tr>
                <td><strong>Vorgabe</strong></td>
                <td>MMS-basiert, −1 unter Bar/1d, max. 9 Steine</td>
                <td>MMS-basiert, −2 unter Bar/1k, max. 9 Steine</td>
                <td>Keine (Gleichauf)</td>
              </tr>
              <tr>
                <td><strong>Komi</strong></td>
                <td>6,5 Gleichauf · 0,5 bei Vorgabe</td>
                <td>6,5 Gleichauf · 0,5 bei Vorgabe</td>
                <td>6,5 Gleichauf</td>
              </tr>
              <tr>
                <td><strong>Setzverfahren (in Gruppe)</strong></td>
                <td>R1–2: Split &amp; Random (nach GoR)<br />R3+: Split &amp; Slip</td>
                <td>R1–2: Split &amp; Random (nach GoR)<br />R3+: Split &amp; Slip</td>
                <td>R1–2: <strong>Kreuzpaarung</strong> (1–3, 2–4; Mitte hoch/runter)<br />R3+: <strong>Faltpaarung</strong> (1–4, 2–3; Höchster runter / Niedrigster hoch)</td>
              </tr>
              <tr>
                <td><strong>Verein / Land / Familie</strong></td>
                <td>Vermeidung aktiv (deaktiviert ab Bar oder 1d)</td>
                <td>Vermeidung aktiv (deaktiviert ab Bar oder 1d)</td>
                <td>Aus</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="callout-grid">
          <div class="callout">
            <strong>Wann „EGF Standard“?</strong>
            <p>
              Empfohlen für die meisten EGF-gewerteten Wochenendturniere. Folgt den aktuellen
              EGF-Turniersystemregeln mit direktem Vergleich (EGFDC), SOS-1 und abgerundeten
              MacMahon-Punkten.
            </p>
          </div>
          <div class="callout">
            <strong>Wann „Classic MacMahon“?</strong>
            <p>
              Für Turniere nach klassischer deutscher Turnierpraxis: Tabelle nach <em>ScoreX</em>
              (Aussetzen bringt keinen Tabellenvorteil), halbe Aussetzpunkte zählen aber für das SOS
              der Gegner, und −2 Vorgabe unterhalb der Bar.
            </p>
          </div>
          <div class="callout">
            <strong>Wann „Deutsches Schweizer System“?</strong>
            <p>
              Für DGoB-Meisterschaften (z. B. Vorrunden, Damen-, Jugend- oder Paar-Go-Meisterschaft)
              und homogene Gleichauf-Turniere: 2 Runden Kreuzpaarung nach Setzliste (optional per
              Setzplatz-Feld oder CSV-Spalte <code class="mono">seed</code>, sonst nach GoR), ab
              Runde 3 Faltpaarung nach SOS.
            </p>
          </div>
        </div>
      </section>

      <section id="scoring" class="guide-section">
        <h2>2. Aussetzen, Freilos &amp; Jigo (halbe Punkte)</h2>
        <p>
          Bei nicht gespielten Runden und Unentschieden gibt es drei verschiedene Fälle, die sich
          je nach Vorlage unterschiedlich auf Tabelle, Gegnerpunkte (SOS) und Auslosung auswirken:
        </p>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Ereignis</th>
                <th>EGF Standard</th>
                <th>Classic MacMahon</th>
                <th>Dt. Schweizer System</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Sieg</strong> (auch kampflos)</td>
                <td>+1 MMS · Gegner-MMS ins SOS</td>
                <td>+1 ScoreX · +1 MMS · Gegner-MMS ins SOS</td>
                <td>+1 NBW · Gegner-NBW ins SOS</td>
              </tr>
              <tr>
                <td><strong>Freilos (Bye)</strong><br /><span class="muted">ungerade Teilnehmerzahl</span></td>
                <td>+1 MMS · eigenes Start-MMS ins SOS</td>
                <td>+1 ScoreX · +1 MMS · eigenes Start-MMS ins SOS</td>
                <td>+1 NBW · 0 ins SOS</td>
              </tr>
              <tr>
                <td><strong>Aussetzen</strong><br /><span class="muted">freiwillig abgemeldet</span></td>
                <td>
                  +0,5 Roh-MMS, Summe abgerundet<br />
                  <span class="muted">1× = +0 (auch für Gegner-SOS), 2× = +1</span><br />
                  eigenes Start-MMS ins eigene SOS
                </td>
                <td>
                  <strong>+0 ScoreX</strong> (Tabelle)<br />
                  <strong>+0,5 MMS</strong> (zählt für Gegner-SOS)<br />
                  eigenes Start-MMS ins eigene SOS
                </td>
                <td>+0 NBW · 0 ins SOS</td>
              </tr>
              <tr>
                <td><strong>Jigo (Unentschieden)</strong></td>
                <td>
                  +0,5 Roh-MMS, Summe abgerundet<br />
                  <span class="muted">EGF-Regeln gehen von halbem Komi aus</span>
                </td>
                <td>
                  <strong>+0,5 ScoreX</strong> &amp; <strong>+0,5 MMS</strong><br />
                  <span class="muted">bleibt in Tabelle &amp; SOS voll erhalten</span>
                </td>
                <td>
                  <strong>+0,5 NBW</strong><br />
                  <span class="muted">bleibt in Tabelle &amp; SOS voll erhalten</span>
                </td>
              </tr>
              <tr>
                <td><strong>Niederlage</strong></td>
                <td>+0 · Gegner-MMS ins SOS</td>
                <td>+0 · Gegner-MMS ins SOS</td>
                <td>+0 · Gegner-NBW ins SOS</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="example-box">
          <h3>Rechenbeispiel: 1k setzt Runde 1 aus</h3>
          <p>
            Ein 1k startet mit Basis-MMS <strong>29</strong> und meldet sich für Runde 1 ab:
          </p>
          <ul>
            <li>
              <strong>Classic MacMahon:</strong> Nach Runde 1 hat der Spieler
              <strong>ScoreX = 29</strong> und <strong>MMS = 29,5</strong>. Beide Werte stehen
              nebeneinander in der Tabelle. Beim Losen von Runde 2 wird die Punktegruppe auf
              <strong>29</strong> abgerundet — es entstehen keine isolierten halben Punktegruppen.
              Gleichzeitig zählt sein <strong>MMS = 29,5</strong> im SOS aller seiner Gegner (und er
              wird innerhalb der Gruppe 29 oben einsortiert).
            </li>
            <li>
              <strong>EGF Standard:</strong> Nach der EGF-Turniersystemregel werden aufsummierte
              Punkte im MacMahon/Schweizer System abgerundet (<em>„a player’s accumulated values are
              rounded down; this also affects all tiebreakers“</em>). Nach 1× Aussetzen beträgt der
              MMS daher <strong>29</strong> (für Tabelle, Auslosung und Gegner-SOS). Erst bei 2×
              Aussetzen steigt der MMS um +1 auf <strong>30</strong>.
            </li>
          </ul>
          <p class="muted small-note">
            Hinweis zu halbem Komi &amp; Jigo: Die EGF-Spielregeln verhindern reguläre Unentschieden
            durch halbes Komi (6,5 / 7,5) bzw. klare Unentschieden-Regeln bei ganzzahligem Komi.
            Deshalb behandelt <em>EGF Standard</em> die pauschale Abrundung exakt nach EGF-Regelwerk.
            In Turnieren mit möglichem Jigo bewahren <em>Classic MacMahon</em> (in ScoreX &amp; MMS)
            und <em>Deutsches Schweizer System</em> (in NBW) den halben Punkt.
          </p>
        </div>
      </section>

      <section id="tiebreakers" class="guide-section">
        <h2>3. Feinwertungen (Tie-Breaker)</h2>
        <dl class="def-list">
          <dt><code class="mono">MMS</code> — MacMahon-Punkte</dt>
          <dd>
            Start-MMS (aus Spielstärke zwischen Floor und Bar, optional +1 Supergruppe und manuelle
            Korrektur) plus Siege/Freilose plus Aussetzpunkte. Bei <em>EGF Standard</em> abgerundet,
            bei <em>Classic MacMahon</em> in halben Punkten erhalten.
          </dd>

          <dt><code class="mono">ScoreX</code> — MacMahon-Punkte ohne Aussetzbonus</dt>
          <dd>
            Start-MMS plus tatsächlich erzielte Spielpunkte (Siege, Freilose, Jigos) — ohne halbe
            Aussetzpunkte. Verhindert, dass Aussetzen zu einer besseren Platzierung führt, während
            <code class="mono">MMS</code> weiterhin für Auslosung und Gegner-SOS herangezogen wird.
            Wenn <code class="mono">ScoreX</code> als Tabellenkriterium aktiv ist, zeigt Nigiri
            <code class="mono">MMS</code> direkt daneben an (auf dem Bildschirm, im A4-Ausdruck und
            im EGD-Export).
          </dd>

          <dt><code class="mono">NBW</code> — Siege (Number of Wins)</dt>
          <dd>
            Anzahl der gewonnenen Partien inkl. Freilose (und halbe Punkte bei Jigo). Wird in jeder
            Tabelle zusätzlich ausgewiesen.
          </dd>

          <dt><code class="mono">EGFDC</code> — EGF Direkter Vergleich</dt>
          <dd>
            Teilt eine punktgleiche Gruppe iterativ genau dann auf, wenn <em>alle</em> Spieler der
            Gruppe gleich viele Partien (&gt; 0) gegeneinander gespielt haben. Die internen Punkte
            werden nach EGF-Regel abgerundet; verbleibende Teilgruppen werden erneut geprüft.
          </dd>

          <dt><code class="mono">SOS</code>, <code class="mono">SOS-1</code>, <code class="mono">SOS-2</code></dt>
          <dd>
            Summe der Gegner-MMS (bzw. Gegner-NBW im Swiss). Bei Vorgabepartien wird das gegnerische
            MMS um die Vorgabe korrigiert (Weiß erhält <code class="mono">MMS(S) + H</code>, Schwarz
            erhält <code class="mono">MMS(W) − H</code>). Für Runden mit Freilos oder Aussetzen wird
            im MacMahon das eigene Start-MMS addiert (im Swiss: 0). <code class="mono">SOS-1</code>
            und <code class="mono">SOS-2</code> streichen die 1 bzw. 2 niedrigsten Rundenwerte.
          </dd>

          <dt><code class="mono">SOSOS</code> — Summe der Gegner-SOS</dt>
          <dd>
            Summe der <code class="mono">SOS</code>-Werte aller gespielten Gegner. Für eine
            ausgesetzte Runde wird (wie in OpenGotha/Pairgoth) <code class="mono">Start-MMS × Runden</code>
            addiert; für ein Freilos wird 0 addiert.
          </dd>

          <dt><code class="mono">SODOS</code>, <code class="mono">CUSS</code>, <code class="mono">GoR</code>, <code class="mono">Los</code></dt>
          <dd>
            <code class="mono">SODOS</code> summiert nur die (vorgabekorrigierten) Punktzahlen der
            besiegten Gegner (bei Jigo hälftig). <code class="mono">CUSS</code> ist die kumulative
            Summe der eigenen Rundenstände nach Runde 1..n. <code class="mono">GoR</code> nutzt das
            Ausgangs-EGF-Rating; <code class="mono">Los</code> bricht verbleibende Gleichstände
            deterministisch anhand der Spieler-ID.
          </dd>
        </dl>
      </section>

      <section id="pairing" class="guide-section">
        <h2>4. Auslosungsalgorithmus</h2>
        <p>
          Nigiri bestimmt Paarungen durch ein <strong>exaktes Maximum-Weight-Perfect-Matching</strong>
          (Edmonds-Blossom-Algorithmus mit exakter Ganzzahl-Arithmetik ohne Rundungsfehler). Jedes
          mögliche Paar erhält ein Gewicht nach klar getrennten Prioritätsstufen:
        </p>

        <ol class="prio-list">
          <li>
            <strong>Harte Regeln &amp; Wiederholungen:</strong> Gesperrte Paare (<em>Forbidden</em>)
            werden ausgeschlossen (Notfall-Fallback nur, wenn sonst keine vollständige Paarung
            existiert). Doppelpaarungen werden mit Gewicht <code class="mono">5×10¹⁴</code> vermieden;
            unerwünschte Paare (<em>Unwanted</em>) erhalten einen starken Abzug
            (<code class="mono">5×10¹¹</code>).
          </li>
          <li>
            <strong>Punktegruppen (Main 1):</strong> Die Differenz zwischen Punktegruppen (im
            MacMahon ganzzahlig über <code class="mono">floor(MMS)</code>; im Deutschen Schweizer
            System in halben Punkten, damit Jigos zusammen bleiben) wird konkav minimiert
            (<code class="mono">10¹¹</code>). So werden zwei Sprünge um je 1 Punkt deutlich gegenüber
            einem Sprung um 2 Punkte bevorzugt.
          </li>
          <li>
            <strong>Hoch-/Runterlosen ausgleichen (DUDD, Main 2):</strong> Muss zwischen Gruppen
            gepaart werden (<code class="mono">10⁸</code>), bevorzugt Nigiri Spieler, die noch nicht
            in dieselbe Richtung gelost wurden, und gleicht frühere Auf-/Abwärtslosungen wieder aus.
            Als gewichtete Positionspräferenz wird im MacMahon sowie in Runde 1–2 des Deutschen
            Schweizer Systems die <em>Mitte</em> der jeweiligen Gruppe bevorzugt; ab Runde 3
            (Faltpaarung) wird gemäß DGoB-Regel der SOS-<em>Höchste</em> zum Herunterlosen und der
            SOS-<em>Niedrigste</em> zum Herauflosen bevorzugt (Vorauslosungs-Ausgleich,
            Wiederholungsvermeidung und Setzgewichte wirken dabei mit). In <em>Classic MacMahon</em>
            zählt auch ein halber Punkt Unterschied (z. B. 29,5 gegen 29,0) als Richtung, sodass
            niemand wiederholt in dieselbe Richtung gelost wird.
          </li>
          <li>
            <strong>Setzen innerhalb der Gruppe (Main 3):</strong> Gewicht <code class="mono">5×10⁶</code>.
            In MacMahon-Runden 1–2 wird die obere gegen die untere Hälfte der Gruppe zufällig
            (deterministisch reproduzierbar) gepaart (<em>Split &amp; Random</em> nach GoR), ab Runde
            3 systematisch verschoben (<em>Split &amp; Slip</em>). Im <em>Deutschen Schweizer System</em>
            erfolgt in Runde 1–2 die <em>Kreuzpaarung</em> (1–3, 2–4 nach Setzliste/GoR) und ab Runde
            3 die <em>Faltpaarung</em> (1–4, 2–3 nach SOS).
          </li>
          <li>
            <strong>Verein, Land &amp; Familie (Secondary):</strong> Gewicht <code class="mono">10¹¹</code>,
            skaliert über erlaubte Punktedifferenz (Verein bis 3, Land bis 1). Gleicher Nachname
            (Familie) wird in beiden MacMahon-Vorlagen zusätzlich vermieden. Oberhalb der Bar bzw. ab
            1d wird die geografische Vermeidung schrittweise abgeschaltet (1 Spieler darüber: halbes
            Gewicht; beide darüber: aus).
          </li>
          <li>
            <strong>Farbausgleich &amp; Vorgabe:</strong> Bei Gleichauf-Partien wird ausgeglichene
            Weiß/Schwarz-Bilanz bevorzugt (<code class="mono">10³</code>). Bei unvermeidbaren
            Wiederholungen werden die Farben getauscht. Die Vorgabe begrenzt die Pseudostärke auf
            <code class="mono">min(Vorgabe-Schwelle, Bar)</code>, damit Partien in der Spitzengruppe
            immer Gleichauf bleiben — auch wenn Auto-Top-Bar die Bar absenkt.
          </li>
        </ol>

        <h3>Auto-Top-Bar</h3>
        <p>
          Vor Runde 1 berechnet Nigiri automatisch eine ganze Spielstärke als MacMahon-Bar, ohne eine
          Spielstärkegruppe per Rating aufzutrennen (z. B. bei 5 Runden Zielgröße ~12 Spieler, weiches
          Maximum 16; Supergruppen-Hinweis erst ab &gt;24). Sobald Runde 1 erzeugt wird, friert die
          Bar ein und bleibt für das gesamte Turnier stabil.
        </p>

        <h3>Freilos-Auswahl (Bye)</h3>
        <p>
          Bei ungerader aktiver Spielerzahl erhält der Spieler mit den wenigsten bisherigen Freilosen
          und dem niedrigsten aktuellen Punktestand das Freilos. Bei Punktgleichheit wählt Nigiri
          im MacMahon zuerst die schwächste Spielstärke, im Deutschen Schweizer System zuerst den
          niedrigsten Setzplatz (bzw. ungesetzt), dann schwächsten Rang und GoR. Falls gesperrte
          Paare (<em>Forbidden</em>) existieren und der erste Freilos-Kandidat ein gesperrtes Paar
          erzwingen würde, probiert Nigiri automatisch die nächsten Kandidaten in Reihenfolge.
        </p>

        <h3>Entwurf &amp; Veröffentlichung</h3>
        <p>
          Neu erzeugte Runden bleiben zunächst im <strong>Entwurf</strong> — für Spieler auf den
          öffentlichen Seiten unsichtbar. Die Turnierleitung kann Paarungen prüfen, einzelne Tische
          sperren oder tauschen und erst anschließend die Runde veröffentlichen. Bestätigte
          Teilnehmerlisten und eingetragene Ergebnisse veröffentlichter Runden sind hingegen sofort
          live sichtbar.
        </p>
      </section>

      <section id="comparison" class="guide-section">
        <h2>5. Vergleich mit OpenGotha &amp; Pairgoth</h2>
        <p>
          Nigiris Bewertungs- und Gewichtungsmodell orientiert sich eng an OpenGotha und Pairgoth
          (Apache-2.0) und ist im OpenGotha-XML-Export direkt austauschbar. Bewusste Abweichungen:
        </p>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Bereich</th>
                <th>OpenGotha / Pairgoth</th>
                <th>Nigiri</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>MacMahon-Bar</strong></td>
                <td>Manuell vor Runde 1 zu setzen</td>
                <td><strong>Auto-Top-Bar</strong> standardmäßig aktiv (manuell übersteuerbar), friert ab Runde 1 ein</td>
              </tr>
              <tr>
                <td><strong>Vorgabe-Obergrenze</strong></td>
                <td>Nur <code class="mono">rankThreshold</code></td>
                <td><code class="mono">min(rankThreshold, mmBar)</code> — Spitzengruppe bleibt auch bei gesenkter Bar immer Gleichauf</td>
              </tr>
              <tr>
                <td><strong>Familienvermeidung</strong></td>
                <td>Standardmäßig aus (Pairgoth nur innerhalb desselben Vereins)</td>
                <td>Standardmäßig an in beiden MacMahon-Vorlagen, auch vereinsübergreifend</td>
              </tr>
              <tr>
                <td><strong>Freilos-Gleichstand</strong></td>
                <td>Nach Name / Liste</td>
                <td>Schwächste Spielstärke zuerst; automatischer Ausweichkandidat bei gesperrten Paaren</td>
              </tr>
              <tr>
                <td><strong>Spielstärke vs. Rating</strong></td>
                <td>OpenGotha: Spielstärke · Pairgoth: Rating</td>
                <td>Deklarierte Spielstärke standardmäßig (wie OpenGotha); optional „Nach Rating auslosen“</td>
              </tr>
              <tr>
                <td><strong>Große Felder (&gt;150)</strong></td>
                <td>Vollständiger Graph</td>
                <td>Bis 150 Spieler exakter vollständiger Graph; darüber adaptives Punkteband mit automatischem Vollgraph-Fallback, falls Rematch/Unwanted vermeidbar wäre</td>
              </tr>
              <tr>
                <td><strong>CUSSM</strong></td>
                <td>OpenGotha: Summe Runden-MMS · Pairgoth: Summe Siege</td>
                <td>Summe Runden-MMS (wie OpenGotha)</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    {:else}
      <header class="guide-header">
        <p class="eyebrow">Guide</p>
        <h1>Presets, Scoring &amp; Pairing</h1>
        <p class="lead">
          Exact documentation of how Nigiri’s format presets score games, handle absences, compute
          handicaps, and pair rounds — so tournament directors and players know exactly what to expect.
        </p>
        <nav class="toc" aria-label="Table of contents">
          <a href="#presets">1. Format Presets</a>
          <a href="#scoring">2. Absent Rounds, Byes &amp; Jigo</a>
          <a href="#tiebreakers">3. Tie-Breakers</a>
          <a href="#pairing">4. Pairing Algorithm</a>
          <a href="#comparison">5. Comparison with OpenGotha &amp; Pairgoth</a>
        </nav>
      </header>

      <section id="presets" class="guide-section">
        <h2>1. Format Presets at a Glance</h2>
        <p>
          Nigiri ships with three curated presets. Core tournament settings (MacMahon bar, handicap,
          time control, standings criteria) can be edited in Settings; internal pairing weights follow
          the chosen preset.
        </p>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Setting</th>
                <th>EGF Standard <span class="badge badge-blue">Default</span></th>
                <th>Classic MacMahon</th>
                <th>German Swiss</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Standings criteria</strong></td>
                <td class="mono">MMS → EGFDC → SOS-1 → GoR → Lottery</td>
                <td class="mono">ScoreX → SOS → SOSOS<br /><span class="muted">(MMS &amp; Wins shown alongside)</span></td>
                <td class="mono">NBW → SOSW → SOSOSW</td>
              </tr>
              <tr>
                <td><strong>Pairing sort order</strong></td>
                <td class="mono">MMS → SOS → GoR</td>
                <td class="mono">MMS → SOS → SOSOS</td>
                <td class="mono">R1–2: NBW → Seed #/GoR<br />R3+: NBW → SOSW → SOSOSW → Seed #/GoR</td>
              </tr>
              <tr>
                <td><strong>Absent round</strong></td>
                <td>+0.5 MMS, total <strong>rounded down</strong> (1 absent = +0, 2 absent = +1)</td>
                <td>+0 ScoreX (standings), <strong>+0.5 MMS</strong> (SOS &amp; pairing, not rounded down)</td>
                <td>+0 points</td>
              </tr>
              <tr>
                <td><strong>Pairing score groups</strong></td>
                <td>Integer groups (<code class="mono">floor</code>)</td>
                <td>Integer groups (<code class="mono">floor(29.5) = 29</code>, no isolated half-point groups)</td>
                <td>Half-point groups (jigo players pair within their own 0.5 group)</td>
              </tr>
              <tr>
                <td><strong>Auto Top Bar</strong></td>
                <td>On (whole rank, freezes on Round 1)</td>
                <td>On (whole rank, freezes on Round 1)</td>
                <td>Off (everyone starts at 0)</td>
              </tr>
              <tr>
                <td><strong>Handicap</strong></td>
                <td>MMS-based, −1 below bar/1d, cap 9</td>
                <td>MMS-based, −2 below bar/1k, cap 9</td>
                <td>None (even games)</td>
              </tr>
              <tr>
                <td><strong>Komi</strong></td>
                <td>6.5 even · 0.5 handicap</td>
                <td>6.5 even · 0.5 handicap</td>
                <td>6.5 even</td>
              </tr>
              <tr>
                <td><strong>In-group seeding</strong></td>
                <td>R1–2: Split &amp; Random (by GoR)<br />R3+: Split &amp; Slip</td>
                <td>R1–2: Split &amp; Random (by GoR)<br />R3+: Split &amp; Slip</td>
                <td>R1–2: <strong>Cross / Split &amp; Slip</strong> (1–3, 2–4; middle DUDD)<br />R3+: <strong>Fold / Split &amp; Fold</strong> (1–4, 2–3; top drawn down, bottom drawn up)</td>
              </tr>
              <tr>
                <td><strong>Club / Country / Family</strong></td>
                <td>Avoidance on (disabled above bar or 1d)</td>
                <td>Avoidance on (disabled above bar or 1d)</td>
                <td>Off</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="callout-grid">
          <div class="callout">
            <strong>When to pick EGF Standard</strong>
            <p>
              Recommended for most EGF-rated weekend tournaments. Follows the current EGF Tournament
              System Rules with iterative Direct Comparison (EGFDC), SOS-1, and floored MacMahon scores.
            </p>
          </div>
          <div class="callout">
            <strong>When to pick Classic MacMahon</strong>
            <p>
              For traditional MacMahon events using <em>ScoreX</em> standings (sitting out never gains
              standings points), while keeping half-point absent scores in <em>MMS</em> for opponents’
              SOS, plus −2 handicap reduction below the bar.
            </p>
          </div>
          <div class="callout">
            <strong>When to pick German Swiss</strong>
            <p>
              Built for DGoB championship formats (qualifiers, Women’s, Youth, Pair Go) and even-game
              Swiss events: 2 rounds of Cross pairing by seed list (optional Seed # field or CSV
              <code class="mono">seed</code> column, defaulting to GoR), then Fold pairing by SOS from
              Round 3 onward.
            </p>
          </div>
        </div>
      </section>

      <section id="scoring" class="guide-section">
        <h2>2. Absent Rounds, Byes &amp; Jigo (Half-Points)</h2>
        <p>
          Unplayed rounds and draws come in three distinct forms that behave differently across
          standings, opponents’ SOS, and pairing groups depending on the preset:
        </p>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Outcome</th>
                <th>EGF Standard</th>
                <th>Classic MacMahon</th>
                <th>German Swiss</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Win</strong> (incl. forfeit)</td>
                <td>+1 MMS · opponent MMS to SOS</td>
                <td>+1 ScoreX · +1 MMS · opponent MMS to SOS</td>
                <td>+1 NBW · opponent NBW to SOS</td>
              </tr>
              <tr>
                <td><strong>Bye</strong><br /><span class="muted">odd number of players</span></td>
                <td>+1 MMS · own start MMS to SOS</td>
                <td>+1 ScoreX · +1 MMS · own start MMS to SOS</td>
                <td>+1 NBW · 0 to SOS</td>
              </tr>
              <tr>
                <td><strong>Absent (opt-out)</strong><br /><span class="muted">sat out a round</span></td>
                <td>
                  +0.5 raw MMS, total floored<br />
                  <span class="muted">1 absent = +0 (incl. opp. SOS), 2 absent = +1</span><br />
                  own start MMS to own SOS
                </td>
                <td>
                  <strong>+0 ScoreX</strong> (standings)<br />
                  <strong>+0.5 MMS</strong> (counts for opponents’ SOS)<br />
                  own start MMS to own SOS
                </td>
                <td>+0 NBW · 0 to SOS</td>
              </tr>
              <tr>
                <td><strong>Jigo (draw)</strong></td>
                <td>
                  +0.5 raw MMS, total floored<br />
                  <span class="muted">EGF rules assume half-point komi</span>
                </td>
                <td>
                  <strong>+0.5 ScoreX</strong> &amp; <strong>+0.5 MMS</strong><br />
                  <span class="muted">preserved in standings and SOS</span>
                </td>
                <td>
                  <strong>+0.5 NBW</strong><br />
                  <span class="muted">preserved in standings and SOS</span>
                </td>
              </tr>
              <tr>
                <td><strong>Loss</strong></td>
                <td>+0 · opponent MMS to SOS</td>
                <td>+0 · opponent MMS to SOS</td>
                <td>+0 · opponent NBW to SOS</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="example-box">
          <h3>Worked Example: A 1k Sits Out Round 1</h3>
          <p>
            A 1k starts with base MMS <strong>29</strong> and opts out of Round 1:
          </p>
          <ul>
            <li>
              <strong>Classic MacMahon:</strong> After Round 1 the player has
              <strong>ScoreX = 29</strong> and <strong>MMS = 29.5</strong>. Both columns appear side
              by side in the standings table. When pairing Round 2, score groups are floored to whole
              integers (<strong>29</strong>), so no isolated half-point group is created. At the same
              time, <strong>MMS = 29.5</strong> counts toward every opponent’s SOS (and sorts the
              player at the top of group 29).
            </li>
            <li>
              <strong>EGF Standard:</strong> Under the EGF Tournament System Rules, accumulated scores
              in MacMahon and Swiss are rounded down (<em>“a player’s accumulated values are rounded
              down; this also affects all tiebreakers”</em>). After 1 missed round, MMS is therefore
              <strong>29</strong> for standings, pairing, and opponents’ SOS alike. Missing 2 rounds
              reaches +1 (<strong>30</strong>).
            </li>
          </ul>
          <p class="muted small-note">
            Note on komi &amp; jigo: Standard EGF Rules of Play prevent regular draws via half-point
            komi (6.5 / 7.5) or tie-break color rules on integer komi. <em>EGF Standard</em> follows
            the EGF blanket floor rule verbatim; for events where jigo is possible, <em>Classic
            MacMahon</em> (in ScoreX &amp; MMS) and <em>German Swiss</em> (in NBW) preserve the 0.5 point.
          </p>
        </div>
      </section>

      <section id="tiebreakers" class="guide-section">
        <h2>3. Tie-Breakers Explained</h2>
        <dl class="def-list">
          <dt><code class="mono">MMS</code> — MacMahon Score</dt>
          <dd>
            Starting MacMahon score (clamped between floor and bar, plus optional +1 supergroup and
            manual adjustment) plus wins/byes plus absent-round points. Floored in <em>EGF
            Standard</em>; kept to half-points in <em>Classic MacMahon</em>.
          </dd>

          <dt><code class="mono">ScoreX</code> — MacMahon Score without Absent Bonus</dt>
          <dd>
            Starting MacMahon score plus actual game points (wins, byes, jigos), excluding absent
            half-points. Ensures sitting out never improves final rank while <code class="mono">MMS</code>
            continues to drive pairing and opponents’ SOS. Whenever <code class="mono">ScoreX</code> is
            active, Nigiri displays <code class="mono">MMS</code> right next to it (on screen, in A4
            print walllists, and in EGD exports).
          </dd>

          <dt><code class="mono">NBW</code> — Number of Wins</dt>
          <dd>
            Total game wins including byes (and 0.5 for jigo). Always shown as a column in standings.
          </dd>

          <dt><code class="mono">EGFDC</code> — EGF Direct Comparison</dt>
          <dd>
            Iteratively splits a tied subgroup if and only if <em>every</em> player in that subgroup
            played the exact same number of games (&gt; 0) against other players in the subgroup.
            Internal scores are floored per EGF rules, and remaining tied subgroups are checked again.
          </dd>

          <dt><code class="mono">SOS</code>, <code class="mono">SOS-1</code>, <code class="mono">SOS-2</code></dt>
          <dd>
            Sum of opponents’ MMS (or NBW in Swiss). Handicap games adjust the opponent’s score
            (White gets <code class="mono">MMS(B) + H</code>, Black gets <code class="mono">MMS(W) − H</code>).
            Byes and missed rounds add the player’s own starting MMS in MacMahon (0 in Swiss).
            <code class="mono">SOS-1</code> and <code class="mono">SOS-2</code> drop the 1 or 2 lowest
            round contributions.
          </dd>

          <dt><code class="mono">SOSOS</code> — Sum of Opponents’ SOS</dt>
          <dd>
            Sum of played opponents’ <code class="mono">SOS</code>. Matching OpenGotha and Pairgoth, a
            missed round adds <code class="mono">startMMS × rounds</code>, while a bye adds 0.
          </dd>

          <dt><code class="mono">SODOS</code>, <code class="mono">CUSS</code>, <code class="mono">GoR</code>, <code class="mono">Lottery</code></dt>
          <dd>
            <code class="mono">SODOS</code> sums (handicap-adjusted) scores of defeated opponents (half
            for jigo). <code class="mono">CUSS</code> sums round-by-round scores after rounds 1..n.
            <code class="mono">GoR</code> uses pre-tournament EGF rating; <code class="mono">Lottery</code>
            breaks remaining ties deterministically from the player ID.
          </dd>
        </dl>
      </section>

      <section id="pairing" class="guide-section">
        <h2>4. Pairing Algorithm</h2>
        <p>
          Nigiri pairs every round using <strong>exact maximum-weight perfect matching</strong>
          (Edmonds’ primal-dual blossom algorithm with exact safe-integer arithmetic). Each candidate
          pairing receives a weight across separated priority tiers:
        </p>

        <ol class="prio-list">
          <li>
            <strong>Hard constraints &amp; rematches:</strong> Forbidden pairs are excluded (only
            relaxed if no complete matching exists without them). Rematches are avoided at weight
            <code class="mono">5×10¹⁴</code>; soft unwanted pairs incur a strong penalty
            (<code class="mono">5×10¹¹</code>).
          </li>
          <li>
            <strong>Score-group minimization (Main 1):</strong> Gaps between score groups (integer
            <code class="mono">floor(MMS)</code> in MacMahon; half-point groups in German Swiss so
            jigo players stay paired together) are minimized with a concave cost
            (<code class="mono">10¹¹</code>), preferring two 1-point gaps over one 2-point gap.
          </li>
          <li>
            <strong>Draw-up / Draw-down balancing (DUDD, Main 2):</strong> Across different score
            groups (<code class="mono">10⁸</code>), Nigiri avoids drawing the same player up or down
            repeatedly and compensates earlier draws. As a weighted position preference alongside
            prior-float fairness, rematch avoidance, and in-group seeding, MacMahon and German Swiss
            Rounds 1–2 prefer drawing from the <em>middle</em> of each group, while German Swiss
            Round 3+ (Fold) follows DGoB rules by preferring the highest-SOS player (<em>top</em>) to
            float down and the lowest-SOS player (<em>bottom</em>) to float up. In <em>Classic
            MacMahon</em>, half-point score differences (e.g. 29.5 vs 29.0) also record draw direction
            so players are discouraged from being paired in the same direction again.
          </li>
          <li>
            <strong>In-group seeding (Main 3):</strong> Weight <code class="mono">5×10⁶</code>.
            MacMahon rounds 1–2 pair the upper half against the lower half with deterministic
            randomization (<em>Split &amp; Random</em>, seeded by GoR); round 3+ uses <em>Split &amp;
            Slip</em>. <em>German Swiss</em> uses <em>Cross / Split &amp; Slip</em> (1–3, 2–4 by seed
            list / GoR) in Rounds 1–2 and <em>Fold / Split &amp; Fold</em> (1–4, 2–3 by SOS) from Round
            3 onward.
          </li>
          <li>
            <strong>Club, country &amp; family avoidance (Secondary):</strong> Weight
            <code class="mono">10¹¹</code>, scaled by allowed score difference (club up to 3, country
            up to 1). Same-surname (family) avoidance is enabled by default in both MacMahon presets.
            Geo avoidance fades out above the bar or 1d (one player above: half weight; both above:
            disabled).
          </li>
          <li>
            <strong>Color balance &amp; handicap:</strong> Even games reward opposing color balances
            (<code class="mono">10³</code>); unavoidable rematches invert previous colors. Handicap
            caps pseudo-ranks at <code class="mono">min(rankThreshold, mmBar)</code> so top-group
            games stay even even when Auto Top Bar lowers the bar.
          </li>
        </ol>

        <h3>Auto Top Bar</h3>
        <p>
          Before Round 1, Nigiri picks a whole-rank MacMahon bar without splitting any rank group by
          rating (for 5 rounds: target ~12 top-group players, soft max 16, supergroup hint above 24).
          Once Round 1 is generated, the bar freezes for the remainder of the tournament.
        </p>

        <h3>Bye Selection</h3>
        <p>
          With an odd number of active players, the bye goes to the player with the fewest previous
          byes and lowest current score. Equal-score ties pick the weakest rank first in MacMahon, and
          the weakest seed (or unseeded), then weakest rank and GoR in German Swiss. If forbidden-pair
          constraints exist and the first bye choice would force a broken forbidden pair, Nigiri
          automatically tries the next bye candidates in order.
        </p>

        <h3>Draft &amp; Publish Gate</h3>
        <p>
          Generated rounds stay in <strong>draft</strong> (hidden from public and embed views) until
          the TD reviews, optionally locks or swaps games, and clicks Publish. Confirmed player lists
          and entered results for published rounds update live immediately.
        </p>
      </section>

      <section id="comparison" class="guide-section">
        <h2>5. Comparison with OpenGotha &amp; Pairgoth</h2>
        <p>
          Nigiri’s scoring and pairing weights closely follow OpenGotha and Apache-2.0 Pairgoth, and
          tournaments export cleanly to OpenGotha XML. Intentional differences:
        </p>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Area</th>
                <th>OpenGotha / Pairgoth</th>
                <th>Nigiri</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>MacMahon Bar</strong></td>
                <td>Manual setup before Round 1</td>
                <td><strong>Auto Top Bar</strong> on by default (manual override available), freezes on Round 1</td>
              </tr>
              <tr>
                <td><strong>Handicap threshold</strong></td>
                <td><code class="mono">rankThreshold</code> only</td>
                <td><code class="mono">min(rankThreshold, mmBar)</code> — keeps top-group games even when Auto Bar lowers the bar</td>
              </tr>
              <tr>
                <td><strong>Family avoidance</strong></td>
                <td>Off by default (Pairgoth suppresses club bonus within same club only)</td>
                <td>On by default in both MacMahon presets, including across different clubs</td>
              </tr>
              <tr>
                <td><strong>Bye tie-breaks</strong></td>
                <td>Name / list order</td>
                <td>Weakest rank first, plus automatic fallback candidate if a forbidden pair would be forced</td>
              </tr>
              <tr>
                <td><strong>Declared rank vs rating</strong></td>
                <td>OpenGotha: declared rank · Pairgoth: rating</td>
                <td>Declared rank by default (matching OpenGotha), with opt-in “Pair by rating” toggle</td>
              </tr>
              <tr>
                <td><strong>Large fields (&gt;150)</strong></td>
                <td>Complete graph</td>
                <td>Exact complete graph up to 150 players; widening sparse score band above 150 with automatic fallback to the exact complete graph if any avoidable rematch/unwanted pair occurs</td>
              </tr>
              <tr>
                <td><strong>CUSSM</strong></td>
                <td>OpenGotha: sum of round MMS · Pairgoth: sum of wins</td>
                <td>Sum of round-by-round MMS (matching OpenGotha)</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    {/if}
  </article>
</div>

<style>
  .guide-container {
    max-width: 920px;
  }
  .guide-card {
    padding: 28px 32px 36px;
  }
  @media (max-width: 640px) {
    .guide-card {
      padding: 20px 16px 28px;
    }
  }
  .guide-header {
    padding-bottom: 18px;
    border-bottom: 1.5px solid var(--ink);
    margin-bottom: 24px;
  }
  .eyebrow {
    margin: 0 0 4px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ink-muted);
  }
  .guide-header h1 {
    margin: 0 0 8px;
    font-family: var(--font-serif);
    font-size: 28px;
    line-height: 1.2;
    letter-spacing: -0.01em;
  }
  .lead {
    margin: 0 0 16px;
    font-size: 15.5px;
    color: var(--ink-muted);
    max-width: 72ch;
  }
  .toc {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 14px;
    font-size: 13.5px;
    font-weight: 500;
  }
  .toc a {
    color: var(--ink);
    padding: 3px 9px;
    border-radius: var(--radius-sm);
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    text-decoration: none;
  }
  .toc a:hover {
    background: var(--border);
    text-decoration: none;
  }
  .guide-section {
    margin-top: 30px;
    scroll-margin-top: 64px;
  }
  .guide-section:first-of-type {
    margin-top: 0;
  }
  .guide-section h2 {
    margin: 0 0 10px;
    font-family: var(--font-serif);
    font-size: 21px;
    line-height: 1.25;
  }
  .guide-section h3 {
    margin: 18px 0 6px;
    font-size: 15.5px;
    font-weight: 600;
  }
  .guide-section p {
    margin: 0 0 12px;
    max-width: 76ch;
  }
  .guide-section code {
    font-size: 12.5px;
    background: var(--surface-subtle);
    padding: 1px 5px;
    border-radius: 4px;
  }
  .muted {
    color: var(--ink-muted);
  }
  .small-note {
    font-size: 13px;
    margin-top: 10px;
  }
  .callout-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
    margin-top: 14px;
  }
  @media (max-width: 760px) {
    .callout-grid {
      grid-template-columns: 1fr;
    }
  }
  .callout {
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 12px 14px;
    font-size: 13.5px;
  }
  .callout strong {
    display: block;
    margin-bottom: 4px;
  }
  .callout p {
    margin: 0;
    color: var(--ink-muted);
  }
  .example-box {
    margin-top: 14px;
    background: var(--surface-subtle);
    border: 1px solid var(--border);
    border-left: 3px solid var(--ink);
    border-radius: var(--radius-sm);
    padding: 14px 16px;
  }
  .example-box h3 {
    margin-top: 0;
  }
  .example-box ul {
    margin: 6px 0 0;
    padding-left: 20px;
  }
  .example-box li {
    margin-bottom: 6px;
  }
  .def-list {
    margin: 0;
  }
  .def-list dt {
    font-weight: 600;
    margin-top: 12px;
  }
  .def-list dt:first-child {
    margin-top: 0;
  }
  .def-list dd {
    margin: 3px 0 0 0;
    color: var(--ink-muted);
    max-width: 76ch;
  }
  .prio-list {
    margin: 8px 0 14px;
    padding-left: 22px;
    max-width: 76ch;
  }
  .prio-list li {
    margin-bottom: 8px;
  }
</style>
