# ROCCODURO : GPS enduro

Appli web pour téléphone, installable sur l'écran d'accueil. Elle fonctionne en ligne et hors ligne.

## Ce qu'elle fait

- **Carte des chemins colorés** (à partir de zoom 12), avec la probabilité que la moto homologuée soit autorisée :
  - vert (≥ 70 %) : chemin carrossable sans restriction connue, ou explicitement autorisé
  - orange (40–69 %) : riverains seulement, restriction temporaire, voie de desserte privée possible…
  - rouge (< 40 %) : interdiction indiquée (motor_vehicle=no, access=private…), sentier, chemin équestre ou piéton
  - Touche un chemin pour voir le pourcentage et les raisons.
- **Vue satellite** en un geste (bouton « Sat » à droite) : photo aérienne IGN, avec les chemins colorés par-dessus pour repérer bois, champs et clairières.
- **Itinéraire A → B** avec étapes. Un curseur règle la « priorité aux chemins », du plus direct au maximum de chemins. L'itinéraire utilise toujours les routes si besoin et en fournit toujours un : d'abord routes + chemins verts, sinon chemins incertains (signalés), et en tout dernier recours une voie probablement interdite, clairement avertie en rouge.
- **Mes itinéraires** : enregistre tes itinéraires avec un nom, rouvre-les, exporte-les en GPX. Les 20 derniers guidages sont gardés automatiquement. Tout reste disponible hors ligne.
- **Guidage en temps réel** : suivi GPS, consignes vocales en français, recalcul automatique si tu sors de l'itinéraire, écran maintenu allumé, alerte quand tu passes sur un chemin incertain.
- **Signalements** : barrière, panneau d'interdiction, chemin vérifié autorisé, impraticable, autre info. Ils modifient immédiatement les couleurs et le calcul d'itinéraire (rayon de 30 m). Ils sont partagés avec les autres si la base de partage est configurée (voir plus bas).
- **Départements** : les chemins de chaque département se téléchargent une fois sur le téléphone. Ils sont mis à jour chaque semaine et fonctionnent sans réseau. Les fonds de carte sont gardés le long d'un itinéraire ou pour l'écran affiché.
- **Export GPX** de l'itinéraire, à utiliser avec OsmAnd, Garmin, etc.
- Couches IGN en option : forêts publiques, réserves naturelles, arrêtés de biotope.

## Adresse de l'appli

**https://roccoduro.github.io/ROCCODURO/**

Ouvre-la sur ton téléphone. Sur iPhone : Partager → « Sur l'écran d'accueil ». Sur Android : menu ⋮ → « Installer l'application ».

## Comment c'est publié

- Le dossier `app/` contient l'appli.
- `departements.txt` liste les départements proposés dans l'appli. Pour en ajouter un, ajoute une ligne (par exemple `27 Eure`) et enregistre.
- La tâche automatique `.github/workflows/publier.yml` télécharge chaque lundi les extraits OpenStreetMap (Geofabrik). Elle prépare ensuite un fichier par département (`data/dep-78.json`, etc.) avec `tools/build_departements.py`, puis met tout en ligne sur GitHub Pages.
- Dans l'appli, le bouton « Départements » télécharge ces fichiers une fois sur le téléphone. Ensuite, plus aucun serveur n'est nécessaire pour voir les chemins et calculer les itinéraires.

## Activer le partage des signalements entre motards (gratuit)

1. Crée un compte sur https://supabase.com, puis un nouveau projet.
2. Dans *SQL Editor*, colle et exécute :

```sql
create table reports (
  id uuid primary key,
  lat double precision not null,
  lon double precision not null,
  type text not null check (type in ('barrage','interdit','autorise','impraticable','info')),
  comment text check (char_length(comment) <= 300),
  author text check (char_length(author) <= 30),
  created_at timestamptz default now()
);
alter table reports enable row level security;
create policy "lecture"     on reports for select using (true);
create policy "ajout"       on reports for insert with check (true);
create policy "suppression" on reports for delete using (true);
```

3. Dans *Project Settings → API*, copie le **Project URL** et la clé **anon public**.
4. Dans l'appli, ouvre Réglages, colle ces deux valeurs, puis appuie sur « Enregistrer et synchroniser ».
5. Donne ces deux valeurs aux autres motards du groupe.

À noter : avec cette configuration simple, toute personne qui a la clé peut ajouter ou supprimer des signalements. C'est adapté à un groupe de confiance. Pour une appli publique, il faudra des comptes utilisateurs et de la modération.

Sans partage, les signalements restent sur le téléphone. On peut quand même les échanger par fichier (Réglages → Exporter / Importer).

## D'où viennent les données

- **Chemins** : OpenStreetMap (contributeurs OSM, licence ODbL), interrogé via Overpass. Si un chemin est mal renseigné, le mieux est de le corriger dans OpenStreetMap (lien dans la fiche du chemin) : tout le monde en profite.
- **Fonds de carte** : IGN Géoplateforme (Plan IGN, photos aériennes), OpenTopoMap, OpenStreetMap.
- **Recherche d'adresse** : Géoplateforme / Base Adresse Nationale.

## Limites à connaître

- **La couleur est une estimation, pas une garantie.** Le principe vient de la loi du 3 janvier 1991 (art. L362-1 du Code de l'environnement) : la circulation est permise sur les routes, les chemins ruraux et les voies privées ouvertes à la circulation publique. Elle est interdite ailleurs dans les espaces naturels. En revanche, aucune base nationale ne recense les arrêtés municipaux ou préfectoraux, ni la distinction entre chemin rural et chemin d'exploitation privé. **Le panneau sur place fait toujours foi.**
- Les forêts domaniales (ONF), dont la forêt de Rambouillet toute proche, ont des routes forestières généralement fermées aux véhicules à moteur. Active la couche « Forêts publiques » pour les repérer.
- C'est un prototype. Le calcul d'itinéraire se fait dans le téléphone, jusqu'à environ 60–70 km de trajet par calcul. Au-delà, ajoute des étapes.
- Hors des départements téléchargés, l'appli utilise le serveur public Overpass, qui est parfois saturé.

## Fichiers

`app/index.html` (interface), `app/app.js` (carte, navigation, signalements, hors ligne), `core.js` (estimation d'autorisation et calcul d'itinéraire), `sw.js` (mode hors ligne), `manifest.webmanifest` et icônes.
