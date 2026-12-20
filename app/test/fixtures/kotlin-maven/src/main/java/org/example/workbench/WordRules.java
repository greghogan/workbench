package org.example.workbench;

public final class WordRules {
    private WordRules() {
    }

    public static char separator() {
        return ' ';
    }

    public static int sample() {
        return Count.INSTANCE.words(new String[] { "one two", "three" });
    }
}
