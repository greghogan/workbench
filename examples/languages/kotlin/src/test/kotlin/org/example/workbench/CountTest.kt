package org.example.workbench

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class CountTest {
    @Test
    fun countsWordsAcrossArguments() {
        assertEquals(3, Count.words(arrayOf("one two", "three")))
        assertEquals(3, WordRules.sample())
        assertEquals(0, Count.words(emptyArray()))
        assertEquals(0, Count.words(arrayOf("  ")))
        Count.main(emptyArray())
    }
}
