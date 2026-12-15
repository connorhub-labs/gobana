# Test fixtures

Fixed test data the core's tests compare against: server messages and the events, game logs, reports and so on the
core must turn them into.

`cognito`, `copy`, `dgs`, `fox`, `gamelog`, `igs`, `katago`, `kgs`, `ogs`, `playgo`, `report`, `sgf`, `tygem`,
`tygem_ai`, `tygem_play`, `update` and `util` (`.json`) are frozen data from the last Python version of Gobana (git tag
`python-final`, which wrote them with `ts/tools/make_fixtures.py`); nothing regenerates them any more. The others
(`fox_public`, `lg_*`, `yike_*`) are captures of real server answers. When a behaviour changes on purpose, edit the
expected values here by hand in the same change.
