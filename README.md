# 🎿 Draft Skoków

Aplikacja do draftu skoczków narciarskich na sezon Pucharu Świata: snake draft, składy z kapitanem
na każdy weekend, automatyczne pobieranie wyników z FIS i liczenie punktów, kalendarz z wynikami.

## Jak to działa

| Część | Gdzie | Koszt |
|---|---|---|
| Strona (HTML/JS) | GitHub Pages | 0 zł |
| Pobieranie wyników FIS | GitHub Actions (co 2 h, w weekendy co 30 min) | 0 zł |
| Wspólne dane ligi (draft, składy, kapitanowie) | Firebase Firestore (plan Spark) | 0 zł |

Wyniki z FIS zapisywane są w `data/` jako JSON, a punkty liczy przeglądarka – więc po zmianie
punktacji w Ustawieniach wszystko przelicza się od razu, także wstecz.

## Uruchomienie (jednorazowo, ~15 min)

### 1. Firebase (wspólna baza dla Was trojga)
1. Wejdź na https://console.firebase.google.com → **Add project** (np. `skoki-draft`), Analytics można wyłączyć.
2. **Build → Firestore Database → Create database** → wybierz region `eur3` → tryb **production**.
3. Zakładka **Rules**, wklej i opublikuj:
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /leagues/{league} {
         allow read, write: if true;
       }
     }
   }
   ```
   (Każdy, kto zna adres strony, może zmieniać dane ligi – dla zabawy wśród znajomych to wystarczy.
   Na wszelki wypadek w Ustawieniach jest „Pobierz stan ligi” do kopii zapasowej.)
4. **Project settings (⚙) → Your apps → Web (`</>`)** → zarejestruj aplikację → skopiuj obiekt `firebaseConfig`
   i wklej go do pliku `firebase-config.js` w miejsce `null`.

### 2. GitHub
1. Załóż repozytorium (może być publiczne) i wrzuć do niego ten folder.
2. **Settings → Pages → Source: GitHub Actions**.
3. **Actions → „Wyniki FIS + strona” → Run workflow** – pierwsze uruchomienie pobierze dane i opublikuje stronę.
4. Strona będzie pod adresem `https://<twoj-login>.github.io/<nazwa-repo>/`.

#### Częste odświeżanie wyników (cron-job.org)
GitHub często pomija zaplanowane uruchomienia, więc bota co 15 min wywołuje darmowy [cron-job.org](https://cron-job.org):
1. GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**:
   dostęp tylko do tego repozytorium, uprawnienie **Actions: Read and write**, ważność np. 1 rok.
2. cron-job.org → **Create cronjob**: co 15 minut,
   URL `https://api.github.com/repos/<twoj-login>/<nazwa-repo>/actions/workflows/fis.yml/dispatches`,
   w zakładce **Advanced**: metoda **POST**, nagłówki `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`,
   treść `{"ref":"main"}`. Poprawna odpowiedź GitHuba to **204**.

Bot zapisuje i publikuje stronę tylko wtedy, gdy w FIS są nowe dane; otwarta strona sama sprawdza je co 3 minuty.

### 3. Liga
1. **Konto administratora:** pierwsza osoba, która wejdzie na stronę, zakłada ligę – nazwa, **login i hasło admina**,
   **liczba graczy** oraz **kod zaproszenia**. Konto admina służy tylko do zarządzania ligą (nie gra).
2. Admin wylogowuje się i **zakłada swoje konto gracza** tak jak wszyscy (login, hasło, kod zaproszenia).
3. Wysyłasz znajomym link i kod zaproszenia. **Bez kodu nikt nie założy konta**, a po starcie draftu konta zakłada już
   tylko admin (Panel admina → „Załóż konto graczowi”).
4. **Poczekalnia draftu:** w dniu draftu każdy otwiera zakładkę **Draft** – widać, kto już jest. Start jest możliwy
   dopiero, gdy liga jest pełna i **wszyscy gracze są w poczekalni**.
5. Admin klika **Losuj kolejność i zacznij draft** – **aplikacja sama losuje kolejność**, a wynik z godziną
   losowania widzą wszyscy (zakładka Draft). Zapisy się zamykają. Każde ponowne losowanie po resecie draftu zostaje w historii.
6. Draft odbywa się na żywo, każdy na swoim urządzeniu. Kto akurat wybiera, widzi „Twoja kolej!”.
   Jeśli ktoś wyjdzie albo straci internet, **draft się wstrzymuje** i rusza sam, gdy ta osoba wróci.
7. Przed każdym weekendem każdy w zakładce **Drużyny** wybiera kapitana (przycisk **C**) i ewentualnie wstawia rezerwowego.

Każdy gracz ma **login** (do logowania) i osobną **nazwę drużyny** (widoczną w rankingu, drafcie i tabelach). Nazwę drużyny
i **zdjęcie profilowe** zmienia się w menu pod swoim loginem → „Moja drużyna i zdjęcie”.

Logowanie: login + hasło (bez maila). Zapomniane hasło gracza admin ustawia na nowo w Panelu admina (ikona klucza),
każdy może też zmienić swoje hasło w menu pod swoim loginem.

## Co jest w aplikacji

- **Ranking** – tabela ligi, wykres przebiegu sezonu, punkty w każdym weekendzie, najlepsi zawodnicy, statystyki kapitanów.
- **Drużyny** – składy wszystkich graczy na wybrany weekend, kapitanowie, punkty; edycja własnego składu.
- **Kalendarz** – wszystkie weekendy PŚ i MŚ ze zdjęciami skoczni; po kliknięciu konkursu: pełne wyniki z odległościami, kto ma którego zawodnika,
  punkty każdej drużyny i rozbicie na miejsce / bonusy / kapitana.
- **Puchar Świata** – klasyfikacja generalna mężczyzn i kobiet (bieżąca liczona z wyników FIS, zeszłoroczna z FIS) z informacją, kto ma zawodnika.
- **Draft** – tablica draftu na żywo i lista zawodników z filtrami.
- **Zawodnicy** – ile punktów ligi zdobywa każdy skoczek, także wolni.
- **Skokdle** (na stronie głównej) – codzienna zagadka: skoczek dnia (podpowiedzi: płeć, kraj, rocznik, punkty i miejsce
  w PŚ zeszłego sezonu) i skocznia dnia (rozmyte zdjęcie, które się wyostrza), z rankingiem punktów i serii dni.
- **Analityka** – wykresy punktów i pozycji, skąd biorą się punkty, MVP, kapitanowie, punkty na ławce, draft z perspektywy
  sezonu, wiek, siła wg zeszłego sezonu, kraje w składach.
- **Komentarze i reakcje** pod wynikami konkursów oraz reakcje emotkami pod składami drużyn.
- **Panel admina** – konta graczy i hasła, kod zaproszenia, start draftu (z automatycznym losowaniem kolejności), cofanie wyborów, punktacja, kopia zapasowa.

## Zasady zaimplementowane w aplikacji

- Drużyna: 9 zawodników = 6 mężczyzn + 1 kobieta w składzie + 2 rezerwowych (dowolnej płci). Punktują tylko zawodnicy ze składu.
- Snake draft (1–2–3–3–2–1…), każdy zawodnik tylko w jednej drużynie.
- **Konkursy PŚ:** punkty za miejsce wg punktacji PŚ FIS (100, 80, 60 … 1 za 30. miejsce).
- **Mistrzostwa Świata (Falun 2027):** złoto 500, srebro 300, brąz 200, miejsca 4–10 po 50 pkt. W kalendarzu wyróżnione na złoto.
  MŚ trwają dwa weekendy, więc to dwie rundy z osobnym kapitanem.
- **Kwalifikacje:** nie ma punktów za miejsce – liczy się tylko zwycięstwo w kwalifikacjach (+5) i rekord skoczni (+15).
- **Bonusy** (sumują się z punktami za miejsce): najdłuższy skok konkursu +10 (tylko konkurs główny, wszystkie serie,
  remis = obaj), rekord skoczni +15.
- **Kapitan** ×2 za wszystko w danym weekendzie. Zostaje na kolejne weekendy, dopóki gracz go nie zmieni; nie można go zmienić w trakcie weekendu.
- **Kara −20 pkt**, gdy kapitan skończy konkurs PŚ lub MŚ (swojej płci) poza czołową 30 – także gdy odpadnie w kwalifikacjach
  lub nie wystartuje.
- **Mnożnik ×3 raz w sezonie:** każdy wybiera jeden konkurs PŚ (nie kwalifikacje i nie MŚ) i wszystkie punkty jego drużyny w tym
  konkursie – razem z kapitanem i karą – są mnożone przez 3. Ustawia się go w zakładce Drużyny i można zmieniać
  aż do startu wybranego konkursu (godzina z FIS w czasie lokalnym skoczni; dopóki FIS jej nie poda – do północy w dniu konkursu).
- **Rekord skoczni** wykrywany jest automatycznie z oficjalnego protokołu FIS (PDF z wynikami): skok dłuższy od rekordu
  albo rekord z datą tego konkursu. Wyrównanie rekordu nie jest nowym rekordem. Admin może to poprawić w widoku konkursu
  (np. gdy skok z upadkiem nie został uznany).
- Skład i kapitana można zmieniać **osobno dla każdej płci**: kobietę (i kapitana-kobietę) do minuty przed pierwszym startem kobiet w weekendzie, mężczyzn do minuty przed pierwszym startem mężczyzn (od weekendu 27–29.11.2026) (godzina z FIS w czasie
  lokalnym skoczni; dopóki FIS jej nie poda – do północy przed pierwszym dniem), potem są zablokowane.
- Pełne zasady są w aplikacji w zakładce **Zasady** (dostępnej też przed zalogowaniem).
- Liczone są tylko konkursy indywidualne – bez drużynówek, duetów i mikstów.
- Dni i godziny startu pochodzą z oficjalnych programów zawodów FIS (PDF „Event Program”) – baza FIS
  ma kwalifikacje pod datą konkursu, a program ma prawdziwy dzień. W aplikacji wyświetlane są w czasie polskim.
- Wszystkie wartości punktowe admin może zmienić w Panelu admina → Punktacja (również wyłączyć liczenie MŚ).

## Lista zawodników

`data/athletes.json` – **wszyscy skoczkowie ze statusem Active w bazie FIS** (ok. 1350 osób), posortowani wg punktów
PŚ z zeszłego sezonu, potem Pucharu Kontynentalnego i Letniego Grand Prix. `data/photos/` – portrety ok. 190 najlepszych
zawodników z FIS (pozostali mają inicjały). Listę odświeża się ręcznie (Actions → Run workflow → „Odśwież też listę
zawodników”) – najlepiej tylko przed draftem.

## Zdjęcia skoczni

`data/hills/` – zdjęcia skoczni z Wikimedia Commons (wolne licencje, np. CC BY-SA); autor i licencja są w
`data/hills.json` i wyświetlają się pod każdym zdjęciem. Brakujące pobiera `python scraper/hills.py`.

## Profile zawodników

`data/profiles/<id>.json` – kariera z bazy FIS dla zawodników z punktami PŚ zeszłego sezonu: miejsca i punkty
w każdym sezonie, podia, bilans w PŚ / na igrzyskach / MŚ, medale, debiuty. `python scraper/profiles.py`
odświeża profile starsze niż tydzień (bot: najwyżej 15 na uruchomienie), `--all` – wszystkie naraz.
Profil otwiera się po kliknięciu w nazwisko lub zdjęcie zawodnika.

## Lokalnie

```bash
python scraper/fis.py            # pobierz dane bieżącego sezonu do data/
python -m http.server 8080       # potem otwórz http://localhost:8080
```
