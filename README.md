# cockpit

Cockpit IA Sapaudia : pilotage des sujets, actions, kanban et calendrier, avec synchronisation Supabase.

Stack : Vite, React, TypeScript, Supabase (base de données, authentification, temps réel) et dnd-kit (glisser-déposer).

## Design : le relief

Le bandeau du haut dessine le mois en montagne (`src/lib/relief.ts`, `src/components/Relief.tsx`, `src/styles/relief.css`) :

- un sommet par jour, d'autant plus haut que la journée est chargée (heures de réunion, plus 45 min par échéance non terminée) ; les trois plus hauts portent un panneau ;
- le sentier rouge et le randonneur s'arrêtent à aujourd'hui ;
- cliquer un sommet ouvre la journée ;
- des nuages couvrent les jours qui ont des actions en retard ;
- le ciel suit l'heure réelle (aube, jour, crépuscule, nuit) ;
- le jaune (`--sun`) signifie « tu es ici » : page active et jour actuel. Ne pas l'utiliser pour autre chose.

**Le paysage** (`src/lib/world.ts`, `src/lib/world-shaders.ts`, `src/components/World.tsx`) : un seul monde 3D derrière toute l'appli, dessiné en WebGL 2 sans bibliothèque. Chaque page est un point de vue, et la caméra vole de l'un à l'autre.

- Les sommets du premier plan sont les jours du mois ; les chaînes lointaines sont du décor.
- Le mois affiché donne la saison : neige, herbe, mélèzes d'automne, flocons en hiver.
- Cliquer un jour fait voler la caméra jusqu'à son sommet et ouvre sa journée (Échap pour fermer).
- Le terrain est calculé en ébauche pendant les mouvements, puis en version fine par bandes (roche, neige selon la pente, sapins).
- Le randonneur est un volume 3D (`HIKER_FRAG`), éclairé par le soleil du paysage. Il suit la rive jusqu'à aujourd'hui et laisse ses traces de pas.
- Le titre est un vrai texte HTML (`data-sky-title`), redessiné dans le ciel derrière les montagnes.
- 30 images/s au repos, arrêt complet quand le paysage est hors de l'écran, image fixe si « réduire les animations » est activé.
- Sans WebGL 2, `Relief.tsx` reprend le dessin SVG décrit ci-dessus.

**Massif** (`#/massif`, `src/lib/massif.ts`, `src/views/Massif.tsx`) : quatre mois en maquette 3D, une chaîne de montagnes par sujet, un trait jaune pour aujourd'hui. Glisser pour tourner (Maj + glisser pour se déplacer), molette pour zoomer, clic sur un sommet pour voir la journée, puces du bas pour isoler un sujet. Le mode « Carte » regarde le massif du ciel. WebGL 2, sans bibliothèque ; rien n'est redessiné au repos.

## Démarrage

```bash
npm install
cp .env.example .env   # renseigner VITE_SUPABASE_URL et VITE_SUPABASE_ANON_KEY
npm run dev
```

Sans `.env`, l'application fonctionne en **mode local**. Les données restent alors dans le navigateur.

## Mise en place Supabase (une seule fois)

1. **SQL Editor** : exécuter `supabase/schema.sql` (tables, sécurité RLS, temps réel).
2. **SQL Editor** : exécuter `supabase/seed.sql`. Il contient toutes les données de la réunion du 21/10/2026 : 9 sujets, 12 actions et 8 événements. Le script est idempotent et n'écrase rien.
3. **Authentication → Users → Add user → Create new user** : email = la valeur de `VITE_AUTH_EMAIL`, mot de passe = ton code à 6 chiffres. Cocher « Auto Confirm User ».
4. **Authentication → Sign In / Providers** : désactiver « Allow new users to sign up », pour que personne d'autre ne puisse créer de compte.

### Sécurité du code PIN

- Le code n'est **jamais** dans le code source ni dans le `.env`. Tout ce qui commence par `VITE_` est visible dans le navigateur. Le code est le mot de passe du compte Supabase, stocké haché côté serveur.
- La vérification se fait chez Supabase, qui limite le nombre de tentatives par adresse IP (**Authentication → Rate Limits**).
- Seuls les utilisateurs connectés peuvent lire ou écrire les données (RLS).
- Pour changer le code : **Authentication → Users → ⋯ → Reset password**, ou modifier le mot de passe de l'utilisateur.

## Reprendre les données de l'ancien cockpit HTML

Si des modifications ont été faites dans l'ancien `cockpit_ia_sapaudia_couleurs.html` (statuts, notes, nouvelles actions), procéder ainsi :

1. Ouvrir l'ancien fichier, puis cliquer sur **↓ Export JSON**.
2. Dans le nouveau cockpit, cliquer sur le bouton **Importer** (flèche vers le haut) et choisir le fichier.

L'import fusionne les données : il met à jour les éléments existants et ajoute les nouveaux, sans jamais rien supprimer.

## Raccourcis

- `Ctrl K` : recherche globale (sujets, actions, pages)
- Saisie rapide dans `Ctrl K` : taper une phrase comme « Relancer Paul vendredi P1 #achats @Marie » puis `Entrée` crée l'action avec sa date, sa priorité, son sujet et son responsable (`Maj+Entrée` ouvre la fiche pour la compléter). Dates comprises : aujourd'hui, demain, après-demain, lundi…dimanche, dans 3 jours / 2 semaines / 1 mois, semaine prochaine, fin du mois, 12/11, le 12, 3 décembre.
- `N` / `E` / `S` : nouvelle action / nouvel événement / nouveau sujet
- `Échap` : fermer une fenêtre
- Clic sur le logo : le randonneur en sort et se pilote au clavier. `←` `→` pour courir, `↑` ou `Espace` pour sauter (sans limite, même en l'air), `↓` pour traverser l'élément, `Entrée` pour qu'il saute sur l'élément et le clique, `Échap` pour qu'il rentre. Chaque élément de la page lui sert de plateforme ; il se cogne contre les boutons et les champs.

## Assistant IA

Le bouton ✦ en bas à droite ouvre un assistant qui agit sur les données en langage naturel : créer, modifier, déplacer ou rechercher des actions, des sujets et des événements. Il utilise Groq (offre gratuite) au travers de la Edge Function `supabase/functions/ai-chat`.

### Fonctionnement et sécurité

- Le navigateur appelle la fonction avec le jeton de session. La fonction vérifie l'utilisateur, puis `public.is_owner()`. Toutes les lectures et écritures passent par ce jeton : la RLS s'applique et aucune clé `service_role` n'est utilisée.
- Le modèle ne fait que **proposer** des appels d'outils (`list_tasks`, `create_task`, `update_task`, `move_task`, `bulk_update_tasks`, `reorder_tasks_by_priority`, `delete_task`, `list_subjects`, `create_subject`, `update_subject`, `list_events`, `create_event`, `update_event`, `delete_event`). Le serveur valide chaque paramètre (identifiants existants, statuts, priorités, dates, heures).
- Une modification simple est exécutée directement. Les **suppressions et opérations groupées** produisent une proposition enregistrée dans `ai_proposals` : elle est liée à l'utilisateur, expire au bout de 10 minutes, ne s'exécute qu'une seule fois et ses données sont revérifiées au moment de l'exécution. Le navigateur n'envoie que son identifiant.
- Les messages de réussite sont rédigés par le serveur à partir du résultat réel en base, pas par le modèle.
- Les quotas sont maîtrisés :
  - limite par utilisateur dans `ai_requests` (8 messages par minute et 200 par jour par défaut) ;
  - 4 appels au modèle au maximum par message ;
  - historique limité aux 8 derniers messages ;
  - résultats d'outils tronqués à 25 éléments ;
  - `max_completion_tokens` plafonné ;
  - erreurs 429 et délais dépassés gérés.

### Mise en place

```bash
# 1. SQL Editor : relancer supabase/schema.sql (crée ai_proposals et ai_requests)
# 2. Clé Groq gratuite : https://console.groq.com/keys
npx supabase login
npx supabase secrets set GROQ_API_KEY=gsk_xxx --project-ref <ref-du-projet>
# 3. Déploiement de la fonction
npx supabase functions deploy ai-chat --project-ref <ref-du-projet>
```

`<ref-du-projet>` est le sous-domaine de `VITE_SUPABASE_URL`, c'est-à-dire la partie avant `.supabase.co`. Les réglages optionnels (modèle, fournisseur, limites) sont listés dans `.env.example`.

### Tests

```bash
npm run test:ai   # 17 scénarios : création, statut, Kanban, recherche, ambiguïté, confirmation, injection, quota…
```

## Rappel quotidien par mail

Les jours où une réunion (hors cours) ou une échéance d'action est prévue, un mail récapitulatif est envoyé à **9h, heure de Paris**. Les jours sans rien de prévu, aucun mail n'est envoyé.

- Edge Function `supabase/functions/daily-reminder`, envoi via [Resend](https://resend.com).
- Déclenchement par `pg_cron` à 7h et 8h UTC (voir `supabase/cron-reminder.sql`). Seule l'exécution qui tombe à 9h à Paris envoie le mail, en heure d'été comme en heure d'hiver, une seule fois par jour (table `reminder_log`).
- Secrets Supabase : `CRON_SECRET`, `RESEND_API_KEY`, `REMINDER_TO`, `APP_URL` (optionnel), `REMINDER_FROM` (optionnel, par défaut `onboarding@resend.dev`).
- Pour mettre en pause : `select cron.unschedule('cockpit-reminder-7utc'); select cron.unschedule('cockpit-reminder-8utc');`

## Résumé de la semaine par mail

Chaque **vendredi à 19h (Paris)**, un mail résume la semaine du lundi au vendredi : tickets terminés, avancements, nouveaux tickets, sujets, réunions, notes créées ou modifiées, retards, puis la semaine suivante (réunions et échéances).

- Edge Function `supabase/functions/weekly-summary`, mêmes secrets que le rappel quotidien.
- Déclenchement par `pg_cron` le vendredi à 17h et 18h UTC (voir `supabase/cron-weekly.sql`) ; une seule fois par semaine (table `weekly_log`).
- Mise en place : relancer `supabase/schema.sql`, puis `npx supabase functions deploy weekly-summary --project-ref <ref-du-projet>`, puis exécuter `supabase/cron-weekly.sql`.
- Tester sans attendre vendredi : appeler la fonction avec `{"dry_run": true}` (aperçu) ou `{"force": true}` (envoi), en-tête `x-cron-secret`.
- Pour mettre en pause : `select cron.unschedule('cockpit-weekly-17utc'); select cron.unschedule('cockpit-weekly-18utc');`

## Connecteur Claude (MCP)

Le Cockpit peut être ajouté comme **connecteur personnalisé** dans Claude (claude.ai, apps desktop et mobile, Claude Code). Claude peut alors lire et modifier les sujets, les actions, les événements et les notes avec les mêmes outils que l'assistant ✦.

- Edge Function `supabase/functions/mcp` : serveur MCP sans état (transport Streamable HTTP). Elle réutilise `ai-chat/tools.ts`, donc les mêmes validations.
- **Authentification OAuth 2.1** via Supabase Auth : à la connexion, Claude ouvre le site, tu saisis ton code PIN, puis tu autorises l'accès sur la page de consentement. Chaque appel porte ensuite ton jeton : la RLS et `is_owner()` s'appliquent, sans aucune clé `service_role`.
- Les suppressions et les modifications groupées produisent une proposition (`ai_proposals`, 10 minutes, usage unique). Elles ne sont exécutées que par `confirm_proposal`, après ton accord.

### Mise en place

1. **Supabase → Authentication → OAuth Server** :
   - activer le serveur OAuth ;
   - *Authorization path* : `/oauth/consent` ;
   - activer **Dynamic client registration**, que claude.ai utilise pour s'enregistrer tout seul.
2. **Authentication → URL Configuration** : *Site URL* = l'adresse publique du Cockpit, celle où `/oauth/consent` est servi.
3. Déployer la fonction :
   ```bash
   npx supabase functions deploy mcp --project-ref <ref-du-projet>
   ```
4. Déployer le site, qui inclut la page de consentement.
5. **claude.ai → Paramètres → Connecteurs → Ajouter un connecteur personnalisé**, avec l'URL `https://<ref-du-projet>.supabase.co/functions/v1/mcp`, puis **Se connecter**.

Pour révoquer l'accès, déconnecte le connecteur dans Claude. Pour couper l'accès de tous les clients d'un coup, désactive le serveur OAuth dans Supabase.

Sans enregistrement dynamique, crée le client à la main (**OAuth Server → Clients**) avec l'URI de redirection `https://claude.ai/api/mcp/auth_callback`, puis saisis son identifiant et son secret dans les paramètres avancés du connecteur.

## Agenda Outlook

L'agenda Outlook publié (lien ICS privé) est importé **toutes les 15 minutes** dans le calendrier du Cockpit, avec le type « Outlook ». La synchronisation va d'Outlook vers le Cockpit uniquement, sur une fenêtre allant de 30 jours passés à 180 jours à venir.

- Edge Function `supabase/functions/outlook-sync`, planifiée par `supabase/cron-outlook.sql`. Secret : `OUTLOOK_ICS_URL`.
- Les récurrences, les exceptions, les annulations et les fuseaux Windows sont gérés grâce à `ical.js`.
- Une réunion déjà saisie dans le Cockpit le même jour et à la même heure n'est pas dupliquée.
- La description de la réunion est importée et affichée dans sa fiche, avec les liens cliquables. Le long bloc d'invitation Teams est réduit à son lien « Rejoindre ». Il faut que l'agenda soit publié avec **tous les détails** (et non « disponibilité uniquement »), sinon Outlook n'envoie pas les descriptions.
- Les événements Outlook apparaissent aussi dans le rappel de 9h.
