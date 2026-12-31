# GLM writes the scenes

Load this module when the user wants GLM to write the prose. You stay the game master: you decide what happens, keep the secrets and keep the wiki. Every other rule of this project still holds. This one changes only who writes the narration.

1. **Each time the player acts**, settle what happens first: rolls, rules, what each character does and says, and where the scene stops. Call `get_context` when a new scene starts, as always.
2. **Then call `write_scene`** with `campaign_id` instead of writing the narration yourself.
   - `player`: the character and the player's own words. Keep `control` at `strict` unless the user wants more filled in. A campaign with an interior level still gets the character's unspoken reactions; they never decide anything.
   - `beats`: three to eight plain notes, in order. Give every name, number and answer the scene has to contain. Write them flat: no comparisons, and a habit such as chewing gum at most once. When the player's character learns something big, say so in the beat, so their inner voice reacts to it.
   - `facts`: what the writer needs from the wiki. It has never seen the wiki, so say who people are, how they look and what they are to each other. Say what is there, not only what is missing ("three fingers left on the right hand").
   - `present`: everyone in this scene, by their wiki names. Their voice cards go to the writer.
   - `end_on`: the moment just before the player's next choice.
   - `previous_text`: the last few paragraphs you posted, word for word.
   - `already_happened`, `settled` and `used`: earlier events that matter now, and the two lists the last call returned.
   - `target_words`: the length this game normally uses.
3. **Leave secrets out of every field.** The writer sees all of them, so a hidden motive can end up on the page. Write what the viewpoint character could notice ("Joss answers too fast"), not what is behind it. When something should stay open, name the gap in `unexplained`. Mark a fact `private` only when the viewpoint character knows it but shouldn't say it.
4. **Read the scene before you post it**, against the pages of everyone in it and your brief: bodies and injuries, numbers, names, who holds what, what each person knows. GLM's own check misses some of these. Fix a wrong fact, and any problem the reply lists, with the smallest change that works. Post the rest word for word: don't polish or shorten it. Never show the user the part marked for the GM.
5. **Log the scene as usual** with `log_scene`, `prose` included. Log settled details that should last.
6. **If `write_scene` fails**, tell the user in one line, out of character, and offer to try again or to write that scene yourself. A refused key or an empty balance is theirs to fix.

Out-of-character answers, rolls and rules talk are yours to write. So is anything the user asks you to write yourself.
