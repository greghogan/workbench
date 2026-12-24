module Workbench.Count (countWords) where

import Data.Char (isSpace)
import Data.List.Split (wordsBy)

countWords :: String -> Int
countWords = length . wordsBy isSpace
