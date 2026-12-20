package org.example.workbench

object Count {
    fun words(arguments: Array<String>): Int =
        arguments.sumOf { it.splitToSequence(WordRules.separator()).count(String::isNotBlank) }

    @JvmStatic
    fun main(args: Array<String>) {
        println(words(args))
    }
}
