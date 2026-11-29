# Melody Custom Blender Animations (`.vrma`)

Put exported VRM Animation (`.vrma`) files in `public/animations/`. The planner and desktop companion load the clips they use.

## Planner moods

- `idle.vrma` — Cozy default idle loop
- `focus.vrma` — Studying / typing / reading loop (triggered when you start a timer or Study session)
- `relax.vrma` — Chilling / break loop
- `celebrate.vrma` — Happy celebration loop (triggered when you complete a task or Pomodoro)

The sidebar companion uses the idle clip as a fallback, then uses built-in breathing and blinking when no matching clip is available. In the Study Room, `study_bed.vrma` can override the built-in reading pose.

## Desktop free run

- `idle.vrma` — Standing idle
- `walk.vrma` — Walking and coming to the cursor
- `sit.vrma` — Sitting, resting and being picked up
- `wave.vrma` — Greetings and reactions
- `dance.vrma` — Dancing and celebrations

Desktop animations loop while their state is active. Export seamless loops by matching the first and last poses. Transitions blend for 0.35 seconds while each clip plays at its assigned speed.

## How to Export from Blender

1. Install the free **VRM Add-on for Blender** (`VRM-Addon-for-Blender`).
2. Import `Melody.vrm` via `File → Import → VRM (.vrm)`.
3. Animate the armature in Pose Mode.
4. Export via `File → Export → VRM Animation (.vrma)` and save into `public/animations/` using one of the names above.
