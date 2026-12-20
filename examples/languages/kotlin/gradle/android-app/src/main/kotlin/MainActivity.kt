package org.example.workbench.kotlin

import android.app.Activity
import android.os.Bundle
import android.util.Log
import android.widget.TextView
import words

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val count = words("one two  three")
        check(count == 3)
        Log.i("WorkbenchKotlin", "Word count: " + count)
        setContentView(TextView(this).apply { text = count.toString() })
    }
}
