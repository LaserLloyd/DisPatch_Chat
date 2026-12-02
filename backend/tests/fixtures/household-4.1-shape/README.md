Invented data in the shape of a 4.1 data directory, for the 4.2 template and migration tests.

- `roster.yaml` (stands for config.yaml; that name is git-ignored): a whole roster of the 4.1 kind
  (agent bots, direct household bots with an advisor block, eight kids' bots, three personal copies).
  Every name, model, workflow, path and persona is made up; connection ids are the generic ones a
  fresh install uses.
- `profiles.json`: three profiles (Owner, the shared DisPatch profile, Kids), their roles and
  4.1 `household_bots` lists.
- `thread-counts.json`: how many chats each profile has with each bot (invented numbers).
- `bot-kits-state.json`: the kit state file for the two Atlas copies.
- The ids the tests rely on: the templates `atlas`, `almanac`, `advisor` and `kid_*`; agent bots
  with mixed-case ids (`Marlow`, `Quick_Bot`); retired ids that only exist in thread counts.
